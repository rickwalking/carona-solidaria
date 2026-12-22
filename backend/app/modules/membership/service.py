"""Membership use cases.

MembershipService  sign-in, sessions, onboarding, profile, consents, approval, suspension
ConsoleService     the admin console: its sessions, the member pages, roles, cohorts
AccountService     the member's own deletion, restore and export, and Apple's notifications
DeletionTasks      what the worker and the CLI run: deletion steps, purges, retention
"""

import asyncio
import hashlib
import hmac
import logging
import secrets
import time
import uuid
from collections.abc import Awaitable, Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from http import HTTPStatus
from typing import Any, Protocol

from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.access_tokens import ACCESS_TOKEN_TTL, AccessClaims
from app.core.auth import AuthComponents
from app.core.errors import AppError
from app.core.identity import (
    AppleEvent,
    AppleEventType,
    AppleIdentityProvider,
    AppleRevokeError,
    Provider,
    SsoCredentials,
)
from app.core.oidc import ProviderUnavailableError
from app.core.pagination import Cursor
from app.core.purge_ledger import PurgeEntry, PurgeLedger
from app.core.security import NotAuthenticatedError
from app.core.settings import ConsentVersions
from app.core.system.audit import (
    SYSTEM,
    AppleRevocation,
    AuditAction,
    AuditTarget,
    Change,
    record,
)
from app.modules.membership.events import (
    CheckReturningMember,
    ContinueDeletion,
    DeletionStepFailed,
    MemberApproved,
    MemberBlockedMember,
    MemberOnboarded,
    MemberRejected,
    MemberReported,
    MemberSuspended,
    ReturningMemberRecognized,
    RoleGranted,
)
from app.modules.membership.models import (
    DETAILS_MAX_LENGTH,
    MAX_ADMINS,
    REPORT_RETENTION,
    REQUIRED_CONSENTS,
    SUBJECT_HASH_RETENTION,
    AdminSession,
    BirthDate,
    CohortLockedError,
    ConsentKind,
    ConsentRequiredError,
    ConsentVersionOutdatedError,
    DeletionStep,
    Identity,
    InvalidMemberTransitionError,
    Member,
    MemberBlock,
    MemberReport,
    MemberStatus,
    NotACoordinatorError,
    NotAnAdminError,
    NotificationPreferences,
    PhoneNumber,
    RefreshToken,
    ReportReason,
    ReportStatus,
    Role,
    RoleNotAllowedError,
    SelfActionError,
    StepStatus,
    SuspensionReason,
    TooManyAdminsError,
)
from app.modules.membership.repository import MembershipRepository
from app.modules.membership.schemas import (
    AccountExport,
    BlockExport,
    BlockPage,
    BlockRead,
    ConsentExport,
    ConsentRead,
    IdentityExport,
    MemberRead,
    MemberReview,
    MemberRow,
    MemberUpdate,
    NotificationPreferencesRead,
    NotificationPreferencesUpdate,
    OnboardingCreate,
    ReportExport,
    ReportReview,
    ReportRow,
    SafetyExport,
    SessionExport,
    SessionRead,
)
from app.shared.avatar import avatar_tile
from app.shared.clock import Clock, SystemClock
from app.shared.events import Message
from app.shared.ids import new_id

__all__ = [
    "ADMIN_SESSIONS",
    "DETAILS_MAX_LENGTH",
    "SAFETY_DATA",
    "AccountService",
    "CheckReturningMember",
    "ConsoleService",
    "ContinueDeletion",
    "CurrentMember",
    "DeletionStepFailed",
    "DeletionTasks",
    "MemberApproved",
    "MemberBlockedMember",
    "MemberCard",
    "MemberDirectory",
    "MemberNotApprovedError",
    "MemberNotFoundError",
    "MemberOnboarded",
    "MemberRejected",
    "MemberReported",
    "MemberStatus",
    "MemberSuspended",
    "MembershipService",
    "Operator",
    "PersonalData",
    "Recipient",
    "ReportReason",
    "ReportStatus",
    "ReturningMemberRecognized",
    "RideMember",
    "Role",
    "RoleGranted",
    "SafetyService",
    "create_first_admin",
    "forget_old_reports",
]

# They may still sign in, to see their status and manage their consents, but a session
# lasts only as long as its access token.
NO_REFRESH = frozenset(
    {MemberStatus.SUSPENDED, MemberStatus.DELETION_REQUESTED, MemberStatus.PURGED}
)
# Names in `deletion_steps`. The other steps are named after the context that owns them.
SESSIONS_STEP = "membership.sessions"
APPLE_STEP = "membership.apple"
# After a sign-in during the deletion, leave time to restore the account before the new
# Apple authorization is revoked too.
APPLE_REVOKE_DELAY = timedelta(hours=1)
# The worker stops a task after 5 minutes. What is left over runs next time.
TASK_BUDGET_SECONDS = 200
# Else a step that hangs would use up the whole task, and every run after it.
STEP_TIMEOUT_SECONDS = 30
SEARCH_LIMIT = 50
logger = logging.getLogger(__name__)


class InvalidRefreshTokenError(AppError):
    status = HTTPStatus.UNAUTHORIZED
    code = "invalid-refresh-token"


class MemberNotFoundError(AppError):
    status = HTTPStatus.NOT_FOUND
    code = "member-not-found"


class ReportNotFoundError(AppError):
    status = HTTPStatus.NOT_FOUND
    code = "report-not-found"


class MemberNotApprovedError(AppError):
    status = HTTPStatus.FORBIDDEN
    code = "member-not-approved"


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
    async def publish(self, messages: Iterable[Message]) -> None: ...
    async def get_member(self, member_id: uuid.UUID) -> Member | None: ...
    async def lock_member(self, member_id: uuid.UUID) -> Member | None: ...
    async def find_identity(self, provider: Provider, subject: str) -> Identity | None: ...
    async def add_member(self, member: Member, identity: Identity) -> bool: ...
    def add_refresh_token(self, token: RefreshToken) -> None: ...
    async def find_refresh_token(self, token_hash: bytes) -> RefreshToken | None: ...
    async def revoke_family(self, family_id: uuid.UUID, now: datetime) -> bool: ...
    async def revoke_all_sessions(self, member_id: uuid.UUID, now: datetime) -> None: ...
    async def add_steps(self, steps: list[DeletionStep]) -> None: ...
    async def lock_step(self, member_id: uuid.UUID, step: str) -> DeletionStep | None: ...


@dataclass(frozen=True, slots=True)
class MemberCard:
    """What any approved member may see of another one."""

    first_name: str | None  # None once the account was purged.
    tile: int


@dataclass(frozen=True, slots=True)
class MemberContact:
    """Personal data: what the parties of an accepted booking learn about each other."""

    name: str = field(repr=False)
    phone: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class RideMember:
    """What the ride guards need to know, as of the lock."""

    is_approved: bool
    has_required_consents: bool
    is_test: bool

    @property
    def can_ride(self) -> bool:
        return self.is_approved and self.has_required_consents

    def check_can_ride(self) -> None:
        """The approval gate again, now that the member is locked."""
        if not self.is_approved:
            raise MemberNotApprovedError
        if not self.has_required_consents:
            raise ConsentRequiredError


def _to_card(member: Member) -> MemberCard:
    return MemberCard(member.first_name, avatar_tile(member.id))


def _to_ride_member(member: Member) -> RideMember:
    return RideMember(
        member.status is MemberStatus.APPROVED, not member.missing_consents, member.is_test
    )


@dataclass(frozen=True, slots=True)
class Recipient:
    """What decides whether a member gets a notice."""

    status: MemberStatus
    is_test: bool
    preferences: NotificationPreferences


class DirectoryRepository(Protocol):
    async def list_members(self, member_ids: Collection[uuid.UUID]) -> Sequence[Member]: ...
    async def lock_members(self, member_ids: Collection[uuid.UUID]) -> Sequence[Member]: ...
    async def lock_member(self, member_id: uuid.UUID) -> Member | None: ...
    async def has_block(self, one: uuid.UUID, other: uuid.UUID) -> bool: ...
    async def blocked_with(self, member_id: uuid.UUID) -> set[uuid.UUID]: ...
    async def list_blocks(self, member_ids: Collection[uuid.UUID]) -> Sequence[MemberBlock]: ...
    async def approved_ids(
        self, *, is_test: bool, roles: Collection[Role] = tuple(Role)
    ) -> Sequence[uuid.UUID]: ...
    async def expiring_pending(self, now: datetime) -> Sequence[tuple[uuid.UUID, datetime]]: ...


class MemberDirectory:
    """Members as other contexts see them. It needs no secrets, so the worker can use it."""

    def __init__(self, repository: DirectoryRepository) -> None:
        self._repository = repository

    @classmethod
    def on(cls, session: AsyncSession) -> MemberDirectory:
        return cls(MembershipRepository(session))

    async def cards(self, member_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, MemberCard]:
        members = await self._repository.list_members(member_ids)
        return {m.id: _to_card(m) for m in members}

    async def visible_to(
        self, viewer_id: uuid.UUID, member_ids: Collection[uuid.UUID]
    ) -> dict[uuid.UUID, MemberCard]:
        """Only those who can ride, and with no block between them and the viewer. The others
        must look as if they did not exist (EC-M1)."""
        visible = await self._visible(viewer_id, member_ids)
        return {m.id: _to_card(m) for m in visible}

    async def contact_for(self, viewer_id: uuid.UUID, member_id: uuid.UUID) -> MemberContact | None:
        """For the other party of an accepted booking only (ADR 0005). None if hidden."""
        for member in await self._visible(viewer_id, [member_id]):
            if member.name is not None and member.phone is not None:
                return MemberContact(member.name, member.phone)
        return None

    async def able_to_ride(self, member_ids: Collection[uuid.UUID]) -> set[uuid.UUID]:
        """Those approved and with every required consent, as the nearby search shows them."""
        members = await self._repository.list_members(member_ids)
        return {m.id for m in members if _to_ride_member(m).can_ride}

    async def _visible(
        self, viewer_id: uuid.UUID, member_ids: Collection[uuid.UUID]
    ) -> list[Member]:
        blocked = await self._repository.blocked_with(viewer_id)
        members = await self._repository.list_members(set(member_ids) - blocked)
        return [m for m in members if _to_ride_member(m).can_ride]

    async def lock_for_rides(
        self, member_ids: Collection[uuid.UUID]
    ) -> dict[uuid.UUID, RideMember]:
        """They cannot be suspended, or block each other, until this transaction ends, and no
        other ride change that needs one of them runs meanwhile. Lock the event first and
        offers later (plan section 4)."""
        members = await self._repository.lock_members(member_ids)
        return {m.id: _to_ride_member(m) for m in members}

    async def are_blocked(self, one: uuid.UUID, other: uuid.UUID) -> bool:
        """Whether either one blocked the other. Call it with both of them locked."""
        return await self._repository.has_block(one, other)

    async def lock_account(self, member_id: uuid.UUID) -> None:
        """Before storing something for a member: a purge that runs meanwhile must see it."""
        member = await self._repository.lock_member(member_id)
        if member is None or member.status is MemberStatus.PURGED:
            raise MemberNotFoundError

    async def recipients(self, member_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, Recipient]:
        members = await self._repository.list_members(member_ids)
        return {m.id: Recipient(m.status, m.is_test, m.notification_preferences) for m in members}

    async def blocked_pairs(self, member_ids: Collection[uuid.UUID]) -> set[frozenset[uuid.UUID]]:
        """The pairs among them where either one blocked the other."""
        blocks = await self._repository.list_blocks(member_ids)
        return {frozenset((block.blocker_id, block.blocked_id)) for block in blocks}

    async def approved(self, *, is_test: bool) -> Sequence[uuid.UUID]:
        """Every approved member of a cohort."""
        return await self._repository.approved_ids(is_test=is_test)

    async def coordinators(self, *, is_test: bool) -> Sequence[uuid.UUID]:
        """The coordinators and admins of a cohort."""
        roles = (Role.COORDINATOR, Role.ADMIN)
        return await self._repository.approved_ids(is_test=is_test, roles=roles)

    async def admins(self, *, is_test: bool) -> Sequence[uuid.UUID]:
        return await self._repository.approved_ids(is_test=is_test, roles=(Role.ADMIN,))

    async def expiring(self, now: datetime) -> Sequence[tuple[uuid.UUID, datetime]]:
        """Who will be purged within 7 days unless somebody approves them, and since when
        they wait."""
        return await self._repository.expiring_pending(now)

    async def lock_coordinator(self, member_id: uuid.UUID, *, is_test: bool) -> None:
        """For coordinator actions of other contexts on data of one cohort. The coordinator
        stays locked until the transaction ends: lock the event first (plan section 4)."""
        member = await self._repository.lock_member(member_id)
        if member is None or not member.may_coordinate(is_test=is_test):
            raise NotACoordinatorError


class SafetyService:
    """Blocks and reports between members (EC-M1), and the coordinators' review of reports.

    A blocked member must never learn of the block, so nothing here answers differently for
    them: blocking twice, or blocking a deleted account, changes nothing and says nothing.
    Members call it from a booking of theirs (CS-010: another member is a first name and a
    tile, never an id). `block` and `report` leave the commit to the caller.
    """

    def __init__(self, repository: MembershipRepository, clock: Clock) -> None:
        self._repository, self._clock = repository, clock

    @classmethod
    def on(cls, session: AsyncSession, clock: Clock) -> SafetyService:
        return cls(MembershipRepository(session), clock)

    async def block(self, blocker_id: uuid.UUID, blocked_id: uuid.UUID) -> None:
        """Both members are locked first, in id order and `FOR NO KEY UPDATE` (plan section 4),
        so no ride guard of the pair runs meanwhile. Caronas then ends their bookings."""
        members = {m.id: m for m in await self._repository.lock_members({blocker_id, blocked_id})}
        blocked = members.get(blocked_id)
        if blocker_id not in members or blocked is None or blocked.status is MemberStatus.PURGED:
            return  # A tombstone has no blocks (ADR 0009).
        block = MemberBlock.between(blocker_id, blocked_id, self._clock.now())
        if await self._repository.add_block(block):
            await self._repository.publish(block.pull_events())

    async def unblock(self, blocker_id: uuid.UUID, blocked_id: uuid.UUID) -> None:
        """Also for an id that the caller never blocked: the answer is the same."""
        await self._repository.lock_members({blocker_id, blocked_id})
        await self._repository.delete_block(blocker_id, blocked_id)
        await self._repository.commit()

    async def blocks(self, blocker_id: uuid.UUID, cursor: str | None, limit: int) -> BlockPage:
        after = Cursor.decode(cursor) if cursor else None
        rows = await self._repository.page_blocks(blocker_id, after, limit + 1)
        items = [
            BlockRead(member_id=b.blocked_id, first_name=m.first_name, blocked_at=b.created_at)
            for b, m in rows[:limit]
        ]
        last = items[-1] if len(rows) > limit else None
        return BlockPage(
            items=items,
            next_cursor=Cursor(last.blocked_at, last.member_id).encode() if last else None,
        )

    async def report(
        self,
        reporter_id: uuid.UUID,
        reported_id: uuid.UUID,
        *,
        booking_id: uuid.UUID | None,
        reason: ReportReason,
        details: str | None,
    ) -> None:
        """Coordinators are told. The reporter is locked, so that the daily limit holds."""
        reporter = await self._repository.lock_member(reporter_id)
        reported = await self._repository.get_member(reported_id)
        if reporter is None or reported is None:
            raise MemberNotFoundError
        now = self._clock.now()
        filed_today = await self._repository.count_reports_since(reporter_id, now - _DAY)
        report = MemberReport.file(
            reporter,
            reported,
            booking_id=booking_id,
            reason=reason,
            details=details,
            filed_today=filed_today,
            now=now,
        )
        self._repository.add_report(report)
        await self._repository.publish(report.pull_events())

    async def reported_in(self, report_id: uuid.UUID) -> uuid.UUID | None:
        """Who a report is about, for the coordinators' notice. Nothing else of it."""
        report = await self._repository.get_report(report_id)
        return None if report is None else report.reported_id

    # --- coordinators (the admin console) ------------------------------------------------

    async def review_report(
        self, report_id: uuid.UUID, by: uuid.UUID, outcome: ReportStatus
    ) -> Change:
        """Looked at (`reviewed`) or acted on (`actioned`), by a coordinator of its cohort."""
        coordinator = await self._repository.lock_member(by)
        if coordinator is None:
            raise NotACoordinatorError
        report = await self._repository.lock_report(report_id)
        if report is None or not coordinator.may_coordinate(is_test=report.is_test):
            raise ReportNotFoundError
        if report.reported_id == coordinator.recognized_as:
            raise NotACoordinatorError
        before = report.status
        report.review(coordinator, outcome, self._clock.now())
        await self._repository.commit()
        action = (
            AuditAction.REPORT_ACTIONED
            if outcome is ReportStatus.ACTIONED
            else AuditAction.REPORT_REVIEWED
        )
        return Change(
            action, AuditTarget.REPORT, report.id, {"status": before}, {"status": outcome}
        )

    async def list_reports(
        self,
        by: Operator,
        status: ReportStatus | None,
        cursor: str | None,
        limit: int,
        *,
        about: Collection[uuid.UUID] | None = None,
    ) -> tuple[list[ReportRow], str | None]:
        """Newest first, of the coordinator's cohorts, never about the coordinator. `about`
        limits it to reported members."""
        after = None if cursor is None else Cursor.decode(cursor)
        reports = await self._repository.list_reports(
            by.cohorts, status, about, await self._themselves(by), after, limit + 1
        )
        page = reports[:limit]
        names = await self._names({r.reporter_id for r in page} | {r.reported_id for r in page})
        more = len(reports) > limit
        return (
            [_report_row(report, names) for report in page],
            Cursor(page[-1].created_at, page[-1].id).encode() if more else None,
        )

    async def get_report(self, report_id: uuid.UUID, by: Operator) -> ReportReview:
        report = await self._repository.get_report(report_id)
        if (
            report is None
            or report.is_test not in by.cohorts
            or report.reported_id in await self._themselves(by)
        ):
            raise ReportNotFoundError
        people = {report.reporter_id, report.reported_id}
        names = await self._names(people | ({report.reviewed_by} if report.reviewed_by else set()))
        return ReportReview(
            **_report_row(report, names).model_dump(),
            details=report.details,
            booking_id=report.booking_id,
            reviewed_at=report.reviewed_at,
            reviewer_name=names.get(report.reviewed_by) if report.reviewed_by else None,
        )

    async def _themselves(self, by: Operator) -> set[uuid.UUID]:
        """A coordinator never reads the reports about them, nor about an account of theirs
        that was purged: it would expose who reported them."""
        operator = await self._repository.get_member(by.id)
        recognized = operator.recognized_as if operator else None
        return {by.id} | ({recognized} if recognized else set())

    async def _names(self, member_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, str | None]:
        return {m.id: m.name for m in await self._repository.list_members(member_ids)}


def _report_row(report: MemberReport, names: Mapping[uuid.UUID, str | None]) -> ReportRow:
    return ReportRow(
        id=report.id,
        created_at=report.created_at,
        reason=report.reason,
        status=report.status,
        is_test=report.is_test,
        reporter_id=report.reporter_id,
        reporter_name=names.get(report.reporter_id),
        reported_id=report.reported_id,
        reported_name=names.get(report.reported_id),
    )


_DAY = timedelta(days=1)
_CLOCK = SystemClock()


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
            member = Member.sign_up(verified.email, self._auth.clock.now())
            created = await self._repository.add_member(member, identity)
            if created:
                # The worker holds the pepper of the hashes: the API never sees it.
                await self._repository.publish([CheckReturningMember(member_id=member.id)])
            else:
                identity = await self._repository.find_identity(verified.provider, verified.subject)
        if identity is None:
            raise NotAuthenticatedError
        found = await self._repository.lock_member(identity.user_id)
        if found is None or found.status is MemberStatus.PURGED:
            # Purged since the identity was read. The next sign-in starts a new account.
            raise NotAuthenticatedError
        now = self._auth.clock.now()
        identity.refresh_from(verified, now)
        if found.status is MemberStatus.DELETION_REQUESTED and verified.apple_refresh_token_enc:
            await self._revoke_again(found.id, now)

        session = self._open_session(found, new_id(), now)
        await self._repository.commit()
        return session

    async def _revoke_again(self, member_id: uuid.UUID, now: datetime) -> None:
        """This sign-in gave Apple a new authorization, after the step that revokes it."""
        due_at = now + APPLE_REVOKE_DELAY
        if step := await self._repository.lock_step(member_id, APPLE_STEP):
            step.reopen(due_at)
        else:
            await self._repository.add_steps([DeletionStep.start(member_id, APPLE_STEP, due_at)])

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
        member = await self._repository.lock_member(found.user_id)
        if member is None:
            raise InvalidRefreshTokenError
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
        await self._repository.publish(member.pull_events())
        await self._repository.commit()
        return self._to_read(member)

    async def update_profile(self, member_id: uuid.UUID, data: MemberUpdate) -> MemberRead:
        member = await self._lock(member_id)
        member.edit_profile(data.name, PhoneNumber(data.phone) if data.phone else None)
        await self._repository.commit()
        return self._to_read(member)

    async def get_notification_preferences(
        self, member_id: uuid.UUID
    ) -> NotificationPreferencesRead:
        member = await self._repository.get_member(member_id)
        if member is None:
            raise MemberNotFoundError
        return NotificationPreferencesRead.model_validate(member.notification_preferences)

    async def update_notification_preferences(
        self, member_id: uuid.UUID, data: NotificationPreferencesUpdate
    ) -> NotificationPreferencesRead:
        member = await self._lock(member_id)
        changes = data.model_dump(exclude_none=True)
        member.notification_preferences = replace(member.notification_preferences, **changes)
        await self._repository.commit()
        return NotificationPreferencesRead.model_validate(member.notification_preferences)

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
        if kind is ConsentKind.CHURCH_MEMBERSHIP and member.standing is MemberStatus.APPROVED:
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

    # --- coordinator actions ------------------------------------------------------------
    # The admin console calls them and writes the returned `Change` to the audit log, in the
    # same transaction.

    async def approve(self, member_id: uuid.UUID, by: uuid.UUID) -> Change:
        member, coordinator = await self._lock_pair(member_id, by)
        before = member.standing
        member.approve(coordinator, self._versions, self._auth.clock.now())
        await self._repository.publish(member.pull_events())
        await self._repository.commit()
        return _status_change(AuditAction.MEMBER_APPROVED, member, before)

    async def reject(self, member_id: uuid.UUID, by: uuid.UUID) -> Change:
        member, coordinator = await self._lock_pair(member_id, by)
        before = member.standing
        member.reject(coordinator, self._auth.clock.now())
        await self._repository.publish(member.pull_events())
        await self._repository.commit()
        return _status_change(AuditAction.MEMBER_REJECTED, member, before)

    async def reset_to_pending(self, member_id: uuid.UUID, by: uuid.UUID) -> Change:
        member, coordinator = await self._lock_pair(member_id, by)
        before = member.standing
        member.reset_to_pending(coordinator, self._auth.clock.now())
        await self._repository.commit()
        return _status_change(AuditAction.MEMBER_RESET, member, before)

    async def reactivate(self, member_id: uuid.UUID, by: uuid.UUID) -> Change:
        member, coordinator = await self._lock_pair(member_id, by)
        before = member.standing
        member.reactivate(coordinator, self._versions)
        await self._repository.commit()
        return _status_change(AuditAction.MEMBER_REACTIVATED, member, before)

    async def suspend(self, member_id: uuid.UUID, by: uuid.UUID) -> Change:
        member, coordinator = await self._lock_pair(member_id, by)
        member.check_managed_by(coordinator)
        before = member.standing
        await self._suspend(member, SuspensionReason.COORDINATOR, self._auth.clock.now())
        await self._repository.commit()
        return _status_change(AuditAction.MEMBER_SUSPENDED, member, before)

    async def _suspend(self, member: Member, reason: SuspensionReason, now: datetime) -> None:
        """The one path into `suspended`, whoever caused it."""
        member.suspend(reason)
        await self._repository.publish(member.pull_events())
        await self._repository.revoke_all_sessions(member.id, now)

    async def require_coordinator(self, member_id: uuid.UUID, *, is_test: bool) -> None:
        """For coordinator actions of other contexts, on data of one cohort. The member stays
        locked until the transaction ends: lock the event first (plan section 4)."""
        if not (await self._lock(member_id)).may_coordinate(is_test=is_test):
            raise NotACoordinatorError

    async def require_admin(self, member_id: uuid.UUID) -> None:
        """Like `require_coordinator`, for what only an admin may do."""
        if not (await self._lock(member_id)).is_admin:
            raise NotAnAdminError

    # --- helpers ------------------------------------------------------------------------

    async def _lock(self, member_id: uuid.UUID) -> Member:
        member = await self._repository.lock_member(member_id)
        # A tombstone must never get personal data again.
        if member is None or member.status is MemberStatus.PURGED:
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
            deletion_requested_at=member.deletion_requested_at,
            purge_due_at=member.purge_due_at,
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


def _status_change(action: AuditAction, member: Member, before: MemberStatus) -> Change:
    return Change(
        action,
        AuditTarget.MEMBER,
        member.id,
        before={"status": before},
        after={"status": member.standing},
    )


# --- deletion, export and purge (ADR 0009) ----------------------------------------------


type Hook = Callable[[AsyncSession, uuid.UUID], Awaitable[None]]


@dataclass(frozen=True, slots=True)
class PersonalData:
    """What another context keeps about a member, and how to export and erase it.

    Contexts build one in their `service` and `app/personal_data.py` lists them all. Every
    hook gets the member's id, can run more than once and leaves the commit to the caller.
    """

    # Section of the export and name of the deletion step: "caronas".
    name: str
    # Everything the context holds about the member, exact points included, as JSON.
    export: Callable[[AsyncSession, uuid.UUID], Awaitable[Mapping[str, Any]]]
    # Day 30. Runs in the purge's transaction, which holds the member's row: never lock an
    # event here (plan section 4b, lock order).
    purge: Hook
    # Right after the request: cancel rides and notify, drop devices. A transaction of its
    # own with nothing locked. If the account is restored first, it is rolled back.
    on_deletion_requested: Hook | None = None
    # True while the tombstone must recognize the member if they come back (open reports).
    must_recognize: Callable[[AsyncSession, uuid.UUID], Awaitable[bool]] | None = None


async def start_deletion(
    repository: MembershipRepository,
    holders: Sequence[PersonalData],
    member: Member,
    now: datetime,
) -> None:
    """In the transaction of the request: end every session, and plan the other steps."""
    await repository.revoke_all_sessions(member.id, now)
    sessions = DeletionStep.start(member.id, SESSIONS_STEP, now)
    sessions.claim(now)
    sessions.succeed(now)
    names = [h.name for h in holders if h.on_deletion_requested] + [APPLE_STEP]
    await repository.add_steps(
        [sessions, *(DeletionStep.start(member.id, name, now) for name in names)]
    )
    # Starts them at once. The periodic task finds them in the table anyway.
    await repository.publish([ContinueDeletion(member_id=member.id)])


class AccountService:
    """The member's own account. `member_id` always comes from the access token."""

    def __init__(
        self,
        session: AsyncSession,
        auth: AuthComponents,
        consent_versions: ConsentVersions,
        holders: Sequence[PersonalData],
    ) -> None:
        self._session, self._auth, self._holders = session, auth, holders
        self._repository = MembershipRepository(session)
        self._membership = MembershipService(self._repository, auth, consent_versions)

    async def request_deletion(self, member_id: uuid.UUID) -> None:
        """Deactivate now, purge in 30 days. Repeating it changes nothing."""
        member = await self._lock(member_id)
        now = self._auth.clock.now()
        if member.request_deletion(now):
            await start_deletion(self._repository, self._holders, member, now)
            await self._repository.commit()
            logger.info("account deletion requested", extra={"member_id": str(member.id)})

    async def restore(self, member_id: uuid.UUID) -> MemberRead:
        """Back to the status before the request. What the steps did is not undone."""
        member = await self._lock(member_id)
        member.restore(self._auth.clock.now())
        await self._repository.delete_steps(member.id)
        await self._repository.commit()
        logger.info("account restored", extra={"member_id": str(member.id)})
        return await self._membership.get_profile(member.id)

    async def export(self, member_id: uuid.UUID) -> AccountExport:
        profile = await self._membership.get_profile(member_id)
        member = await self._repository.get_member(member_id)
        if member is None:
            raise MemberNotFoundError
        return AccountExport(
            generated_at=self._auth.clock.now(),
            profile=profile,
            created_at=member.created_at,
            approved_at=member.approved_at,
            rejected_at=member.rejected_at,
            notification_preferences=NotificationPreferencesRead.model_validate(
                member.notification_preferences
            ),
            identities=[
                IdentityExport.model_validate(identity)
                for identity in await self._repository.list_identities(member_id)
            ],
            consents=[ConsentExport.model_validate(consent) for consent in member.consents],
            sessions=[
                SessionExport.model_validate(token)
                for token in await self._repository.list_refresh_tokens(member_id)
            ],
            other={h.name: dict(await h.export(self._session, member_id)) for h in self._holders},
        )

    async def on_apple_notification(self, payload: str) -> None:
        """Apple signs these, so the subject is proven. An unknown one is not an error: the
        account may be purged already."""
        if self._auth.apple is None:
            raise ProviderUnavailableError
        event = await self._auth.apple.read_notification(payload)
        if event is None:
            return
        identity = await self._repository.find_identity(Provider.APPLE, event.subject)
        if identity is None:
            return
        member = await self._repository.lock_member(identity.user_id)
        # Read again under the lock.
        identity = await self._repository.find_identity(Provider.APPLE, event.subject)
        if member is None or member.status is MemberStatus.PURGED or identity is None:
            return
        if identity.signed_in_at is not None and event.occurred_at < identity.signed_in_at:
            # Replayed or late: the person has signed in with Apple again since.
            logger.info("outdated Apple notification", extra={"apple_event": event.type})
            return
        await self._apply(event, member, identity)
        await self._repository.commit()
        logger.info(
            "Apple notification applied",
            extra={"apple_event": event.type, "member_id": str(member.id)},
        )

    async def _apply(self, event: AppleEvent, member: Member, identity: Identity) -> None:
        now = self._auth.clock.now()
        match event.type:
            case AppleEventType.EMAIL_ENABLED | AppleEventType.EMAIL_DISABLED:
                # A disabled relay address reaches nobody, so there is no reason to keep it.
                enabled = event.type is AppleEventType.EMAIL_ENABLED
                email = event.email if enabled else None
                if member.email == identity.email_at_provider:
                    member.email = email
                identity.email_at_provider = email
            case AppleEventType.CONSENT_REVOKED:
                # The person stopped using Apple with the app: sign out, keep the account.
                identity.apple_refresh_token_enc = None
                await self._repository.revoke_all_sessions(member.id, now)
            case AppleEventType.ACCOUNT_DELETED:
                # Nobody can sign in to this account any more.
                identity.apple_refresh_token_enc = None
                if member.request_deletion(now):
                    await start_deletion(self._repository, self._holders, member, now)

    async def _lock(self, member_id: uuid.UUID) -> Member:
        member = await self._repository.lock_member(member_id)
        if member is None or member.status is MemberStatus.PURGED:
            raise MemberNotFoundError
        return member


# --- admin console (plan, OPEN-6) -------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Operator:
    """Who uses the console, as they are now: read again on every request."""

    id: uuid.UUID
    role: Role
    is_test: bool
    # The provider confirmed who they are in the last 5 minutes.
    is_fresh: bool

    @property
    def is_admin(self) -> bool:
        return self.role is Role.ADMIN and not self.is_test

    @property
    def cohorts(self) -> frozenset[bool]:
        """Whose data they see: `Member.may_coordinate`, as a set of `is_test` values."""
        return frozenset({self.is_test, True} if self.is_admin else {self.is_test})


class ConsoleService:
    """Sessions of the console and what only the console does with members. Every action
    locks both members, checks the caller's role again and returns what to audit."""

    def __init__(
        self,
        session: AsyncSession,
        auth: AuthComponents,
        consent_versions: ConsentVersions,
        holders: Sequence[PersonalData],
    ) -> None:
        self._clock, self._holders = auth.clock, holders
        self._repository = MembershipRepository(session)
        self._versions = consent_versions.model_dump()

    # --- sessions -----------------------------------------------------------------------

    async def open_session(
        self,
        provider: Provider,
        subject: str,
        authenticated_at: datetime | None,
        *,
        replaces: str | None = None,
    ) -> tuple[str, Operator]:
        """For a verified provider account. It never creates a member. `replaces` is the token
        that the browser had, maybe of someone else: its session ends."""
        identity = await self._repository.find_identity(provider, subject)
        old = await self._repository.find_admin_session(hash_token(replaces)) if replaces else None
        owners = {row.user_id for row in (identity, old) if row is not None}
        # Members before their sessions, and in id order, as everywhere.
        locked = {i: await self._repository.lock_member(i) for i in sorted(owners)}
        member = locked[identity.user_id] if identity else None
        if member is None or not member.is_coordinator:
            logger.warning(
                "admin sign-in refused", extra={"member_id": str(member.id) if member else None}
            )
            raise NotACoordinatorError
        now, token = self._clock.now(), secrets.token_urlsafe(32)
        if replaces and old:
            await self._repository.revoke_admin_session(hash_token(replaces), now)
        admin_session = AdminSession.open(member.id, hash_token(token), authenticated_at, now)
        self._repository.add_admin_session(admin_session)
        await self._repository.commit()
        return token, self._operator(member, admin_session, now)

    async def authenticate(self, token: str, *, lock: bool = False) -> Operator | None:
        """None unless the session is live and its member still is a coordinator. With `lock`,
        that stays true until the caller's transaction ends."""
        admin_session = await self._repository.find_admin_session(hash_token(token))
        if admin_session is None:
            return None
        if lock:
            await self._repository.lock_member(admin_session.user_id)
            # Whoever revokes it holds that lock, so only now is the answer final.
            admin_session = await self._repository.find_admin_session(hash_token(token))
        now = self._clock.now()
        if admin_session is None or not admin_session.is_live(now):
            return None
        member = await self._repository.get_member(admin_session.user_id)
        if member is None or not member.is_coordinator:
            return None
        return self._operator(member, admin_session, now)

    async def close_session(self, token: str) -> None:
        admin_session = await self._repository.find_admin_session(hash_token(token))
        if admin_session is not None:
            await self._repository.lock_member(admin_session.user_id)
            await self._repository.revoke_admin_session(hash_token(token), self._clock.now())
            await self._repository.commit()

    @staticmethod
    def _operator(member: Member, admin_session: AdminSession, now: datetime) -> Operator:
        return Operator(member.id, member.role, member.is_test, admin_session.is_fresh(now))

    # --- member pages -------------------------------------------------------------------

    async def list_members(
        self, by: Operator, status: MemberStatus, cursor: str | None, limit: int
    ) -> tuple[list[MemberRow], str | None]:
        members = await self._repository.list_by_status(
            by.cohorts, status, None if cursor is None else Cursor.decode(cursor), limit + 1
        )
        page = members[:limit]
        more = len(members) > limit
        return (
            await self._to_rows(page, by),
            Cursor(page[-1].pending_since, page[-1].id).encode() if more else None,
        )

    async def search_members(self, by: Operator, text: str) -> list[MemberRow]:
        if not (text := text.strip()):
            return []
        members = await self._repository.search_members(by.cohorts, text, SEARCH_LIMIT)
        return await self._to_rows(members, by)

    async def review(
        self, member_id: uuid.UUID, by: Operator, *, to_identify: bool = False
    ) -> MemberReview:
        """`to_identify` is for a deletion that was asked for outside the app: the coordinator
        has to make sure that it comes from this person. Only who may start it sees the data."""
        member = await self._repository.get_member(member_id)
        if (
            member is None
            or member.status is MemberStatus.PURGED
            or member.is_test not in by.cohorts
        ):
            raise MemberNotFoundError
        if to_identify:
            operator = await self._repository.get_member(by.id)
            if operator is None:
                raise MemberNotFoundError
            member.check_managed_by(operator)
            if member.status is MemberStatus.DELETION_REQUESTED:
                raise InvalidMemberTransitionError
        same_phone = (
            await self._repository.shared_phones([member.phone], by.cohorts) if member.phone else ()
        )
        identifies = to_identify or member.status is MemberStatus.PENDING
        return MemberReview(
            id=member.id,
            name=member.name,
            phone=member.phone,
            status=member.status,
            suspension_reason=member.suspension_reason,
            role=member.role,
            is_test=member.is_test,
            is_onboarded=member.is_onboarded,
            has_current_consents=all(
                (active := member.active_consent(kind)) is not None
                and active.version == self._versions[kind]
                for kind in REQUIRED_CONSENTS
            ),
            approved_at=member.approved_at,
            rejected_at=member.rejected_at,
            purge_due_at=member.purge_due_at,
            birth_date=member.birth_date if identifies else None,
            email=member.email if identifies else None,
            providers=[i.provider for i in await self._repository.list_identities(member.id)],
            same_phone=[
                self._to_row(other, shares_phone=True)
                for other in same_phone
                if other.id != member.id
            ],
            recognized_as=member.recognized_as,
        )

    async def _to_rows(self, members: Sequence[Member], by: Operator) -> list[MemberRow]:
        phones = [member.phone for member in members if member.phone]
        sharing = [m.phone for m in await self._repository.shared_phones(phones, by.cohorts)]
        return [self._to_row(m, shares_phone=sharing.count(m.phone) > 1) for m in members]

    @staticmethod
    def _to_row(member: Member, *, shares_phone: bool) -> MemberRow:
        return MemberRow(
            id=member.id,
            name=member.name,
            status=member.status,
            role=member.role,
            is_test=member.is_test,
            waiting_since=member.pending_since,
            shares_phone=shares_phone,
        )

    # --- actions ------------------------------------------------------------------------

    async def change_role(self, member_id: uuid.UUID, role: Role, by: uuid.UUID) -> Change:
        # Before the members, always: two grants at once must not both see room for one.
        await self._repository.lock_admin_count()
        member, admin = await self._lock_pair(member_id, by)
        before = member.role
        lost_power = member.change_role(role, admin)
        await self._repository.flush()
        if len(await self._repository.list_admins()) > MAX_ADMINS:
            raise TooManyAdminsError
        await self._repository.publish(member.pull_events())
        if lost_power:
            await self._repository.revoke_all_sessions(member.id, self._clock.now())
        await self._repository.commit()
        return Change(
            AuditAction.ROLE_CHANGED,
            AuditTarget.MEMBER,
            member.id,
            before={"role": before},
            after={"role": role},
        )

    async def change_cohort(self, member_id: uuid.UUID, is_test: bool, by: uuid.UUID) -> Change:
        """Only for a member without rides, whatever their state: the database keeps rides and
        members in one cohort, so it refuses the rest (plan section 10)."""
        member, admin = await self._lock_pair(member_id, by, changes_key=True)
        member.check_cohort_change(admin)
        before = member.is_test
        if not await self._repository.change_cohort(member, is_test=is_test):
            raise CohortLockedError
        if member.role is not Role.MEMBER:  # They no longer coordinate their old cohort.
            await self._repository.revoke_all_sessions(member.id, self._clock.now())
            if before and not is_test:  # Nobody was told of a role that reached test data only.
                granted = RoleGranted(member_id=member.id, granted_by=admin.id)
                await self._repository.publish([granted])
        await self._repository.commit()
        return Change(
            AuditAction.MEMBER_COHORT_CHANGED,
            AuditTarget.MEMBER,
            member.id,
            before={"is_test": before},
            after={"is_test": is_test},
        )

    async def revoke_sessions(self, member_id: uuid.UUID, by: uuid.UUID) -> Change:
        """Every device and browser of a coordinator: a lost phone, a leaked cookie."""
        member, admin = await self._lock_pair(member_id, by)
        if member.id == admin.id:
            raise SelfActionError
        if not admin.is_admin:
            raise NotAnAdminError
        if member.role is Role.MEMBER:
            raise InvalidMemberTransitionError
        await self._repository.revoke_all_sessions(member.id, self._clock.now())
        await self._repository.commit()
        return Change(AuditAction.SESSIONS_REVOKED, AuditTarget.MEMBER, member.id)

    async def request_deletion(self, member_id: uuid.UUID, by: uuid.UUID) -> Change:
        """For someone who cannot sign in and asked through the contact address."""
        member, coordinator = await self._lock_pair(member_id, by)
        member.check_managed_by(coordinator)
        before, now = member.status, self._clock.now()
        if not member.request_deletion(now):
            raise InvalidMemberTransitionError
        await start_deletion(self._repository, self._holders, member, now)
        await self._repository.commit()
        return Change(
            AuditAction.MEMBER_DELETION_REQUESTED,
            AuditTarget.MEMBER,
            member.id,
            before={"status": before},
            after={"status": member.status},
        )

    async def _lock_pair(
        self, member_id: uuid.UUID, by: uuid.UUID, *, changes_key: bool = False
    ) -> tuple[Member, Member]:
        members: dict[uuid.UUID, Member] = {}
        for i in sorted({member_id, by}):  # Always in id order (plan section 4).
            if changes_key and i == member_id:
                member = await self._repository.lock_member_key(i)
            else:
                member = await self._repository.lock_member(i)
            if member is None or member.status is MemberStatus.PURGED:
                raise MemberNotFoundError
            members[i] = member
        return members[member_id], members[by]


async def create_first_admin(
    session: AsyncSession, clock: Clock, *, member_id: uuid.UUID | None, phone: str | None
) -> uuid.UUID:
    """The command line's way in, while nobody can use the console (plan, EC-M5). The member
    has registered in the app already."""
    repository = MembershipRepository(session)
    await repository.lock_admin_count()
    admins = await repository.list_admins()
    if any(admin.is_admin for admin in admins) or len(admins) >= MAX_ADMINS:
        raise TooManyAdminsError
    if member_id is None:
        found = await repository.members_by_phone(PhoneNumber(phone or "").value)
        if len(found) > 1:
            raise RoleNotAllowedError  # Ask again with the id: the number is not enough.
        member_id = found[0].id if found else None
    member = await repository.lock_member(member_id) if member_id else None
    if member is None or member.status is MemberStatus.PURGED:
        raise MemberNotFoundError
    now, before = clock.now(), member.role
    member.become_first_admin(now)
    change = Change(
        AuditAction.FIRST_ADMIN_CREATED,
        AuditTarget.MEMBER,
        member.id,
        before={"role": before},
        after={"role": member.role},
    )
    await record(session, SYSTEM, change, now)
    await repository.commit()
    return member.id


async def _export_admin_sessions(session: AsyncSession, member_id: uuid.UUID) -> dict[str, Any]:
    return {
        "sessions": [
            {
                "created_at": row.created_at,
                "expires_at": row.expires_at,
                "revoked_at": row.revoked_at,
                "authenticated_at": row.authenticated_at,
            }
            for row in await MembershipRepository(session).list_admin_sessions(member_id)
        ]
    }


async def _purge_admin_sessions(session: AsyncSession, member_id: uuid.UUID) -> None:
    await MembershipRepository(session).delete_admin_sessions(member_id)


ADMIN_SESSIONS = PersonalData(
    name="admin_sessions", export=_export_admin_sessions, purge=_purge_admin_sessions
)


class PurgeFailedError(Exception):
    """Some accounts could not be purged. The next run tries them again."""


def hash_subject(pepper: SecretStr, provider: Provider, subject: str) -> str:
    """Recognizes a provider account without storing it."""
    key = pepper.get_secret_value().encode()
    return hmac.new(key, f"{provider}:{subject}".encode(), hashlib.sha256).hexdigest()


class _Deadline:
    def __init__(self) -> None:
        self._at = time.monotonic() + TASK_BUDGET_SECONDS

    @property
    def is_over(self) -> bool:
        return time.monotonic() >= self._at


class DeletionTasks:
    """Every method commits per member or per step, and continues where it stopped."""

    def __init__(
        self,
        holders: Sequence[PersonalData],
        apple: AppleIdentityProvider | None,
        ledger: PurgeLedger,
        pepper: SecretStr | None,
        clock: Clock,
    ) -> None:
        self._holders, self._apple, self._ledger = holders, apple, ledger
        self._pepper, self._clock = pepper, clock

    # --- steps --------------------------------------------------------------------------

    async def continue_deletion(self, session: AsyncSession, job: ContinueDeletion) -> None:
        """Handler. A failed step keeps its own schedule, so the job itself succeeds. When a
        step gives up, this job goes to the dead letters, and replaying it starts over."""
        repository = MembershipRepository(session)
        member = await repository.lock_member(job.member_id)
        if member is None or member.status is not MemberStatus.DELETION_REQUESTED:
            return
        now = self._clock.now()
        for step in await repository.list_steps(job.member_id, StepStatus.FAILED):
            step.reopen(now)
        await repository.commit()
        for member_id, name in await repository.due_steps(now, job.member_id):
            await self._run_step(session, member_id, name)

    async def run_due_steps(self, session: AsyncSession) -> None:
        deadline = _Deadline()
        for member_id, name in await MembershipRepository(session).due_steps(self._clock.now()):
            if deadline.is_over:
                break
            await self._run_step(session, member_id, name)

    async def _run_step(self, session: AsyncSession, member_id: uuid.UUID, name: str) -> None:
        repository = MembershipRepository(session)
        step = await repository.lock_step(member_id, name)
        if step is None or step.status is not StepStatus.PENDING:
            await repository.rollback()
            return
        if step.is_exhausted:
            # The last try was killed before it could record anything.
            step.give_up(step.last_error or "killed", self._clock.now())
            await self._audit_apple(session, step)
            await self._report_failure(repository, step, None)
            return
        claim_id = step.claim(self._clock.now())
        await repository.commit()

        extra = {"member_id": str(member_id), "step": name}
        try:
            async with asyncio.timeout(STEP_TIMEOUT_SECONDS):
                await self._work(session, member_id, name)
            # After the work, so its own lock order holds. Without this claim, the member
            # restored the account or signed in with Apple meanwhile: the step runs again if
            # it is still there.
            step = await repository.lock_step(member_id, name)
            if step is None or step.claim_id != claim_id:
                await repository.rollback()
                return
            step.succeed(self._clock.now())
            await self._audit_apple(session, step)
            await repository.commit()
            logger.info("deletion step done", extra=extra)
        except Exception as exc:
            await repository.rollback()
            step = await repository.lock_step(member_id, name)
            if step is None or step.claim_id != claim_id:
                await repository.rollback()
                return
            step.fail(f"{type(exc).__module__}.{type(exc).__qualname__}", self._clock.now())
            await self._audit_apple(session, step)
            await self._report_failure(repository, step, exc)

    async def _audit_apple(self, session: AsyncSession, step: DeletionStep) -> None:
        """The outcome of the Apple revocation, once it has one (plan, OPEN-11)."""
        if step.step != APPLE_STEP or step.status is StepStatus.PENDING:
            return
        identities = await MembershipRepository(session).list_identities(step.member_id)
        if step.status is StepStatus.FAILED:
            outcome = AppleRevocation.FAILED
        elif any(identity.provider is Provider.APPLE for identity in identities):
            outcome = AppleRevocation.REVOKED
        else:
            outcome = AppleRevocation.NOT_NEEDED
        change = Change(
            AuditAction.APPLE_REVOCATION,
            AuditTarget.MEMBER,
            step.member_id,
            after={"outcome": outcome},
        )
        await record(session, SYSTEM, change, self._clock.now())

    async def _work(self, session: AsyncSession, member_id: uuid.UUID, name: str) -> None:
        if name == APPLE_STEP:
            await self._revoke_apple(MembershipRepository(session), member_id)
            return
        hook = next(h.on_deletion_requested for h in self._holders if h.name == name)
        if hook:
            await hook(session, member_id)

    async def _revoke_apple(self, repository: MembershipRepository, member_id: uuid.UUID) -> None:
        identities = await repository.list_identities(member_id)
        tokens = [i.apple_refresh_token_enc for i in identities if i.apple_refresh_token_enc]
        await repository.commit()  # No transaction stays open during the calls.
        for token in tokens:
            if self._apple is None:
                raise AppleRevokeError
            await self._apple.revoke(token)
            await repository.forget_apple_token(token)

    async def _report_failure(
        self, repository: MembershipRepository, step: DeletionStep, exc: Exception | None
    ) -> None:
        member_id = step.member_id
        extra = {"member_id": str(member_id), "step": step.step, "attempts": step.attempts}
        gave_up = step.status is StepStatus.FAILED
        if gave_up:
            await repository.dead_letter(
                ContinueDeletion(member_id=member_id),
                handler=step.step,
                last_error=step.last_error or "",
                failed_at=self._clock.now().isoformat(),
            )
            await repository.publish([DeletionStepFailed(member_id=member_id)])
        await repository.commit()
        if gave_up:
            logger.error("deletion step gave up", exc_info=exc, extra=extra)
        else:
            logger.warning("deletion step will be retried", exc_info=exc, extra=extra)

    # --- purge --------------------------------------------------------------------------

    async def purge_due_accounts(self, session: AsyncSession) -> None:
        """Accounts pending for 30 days or rejected for a year, and deletions requested 30
        days ago."""
        repository, now = MembershipRepository(session), self._clock.now()
        for member_id in await repository.expired_accounts(now):
            # Committed first. From here nobody can approve or restore the account, so the
            # ledger never names one that lives on.
            member = await repository.lock_member(member_id)
            if member and member.expire(now):
                await start_deletion(repository, self._holders, member, now)
            await repository.commit()
        await self.purge_requested(session, _Deadline())

    async def purge_requested(
        self, session: AsyncSession, deadline: _Deadline | None = None
    ) -> None:
        """Without a deadline every due account gets its turn."""
        repository, failed = MembershipRepository(session), 0
        for member_id in await repository.due_purges(self._clock.now()):
            if deadline and deadline.is_over:
                break
            try:
                await self._purge_if_due(session, member_id)
            except Exception as exc:
                await repository.rollback()
                failed += 1
                logger.warning("purge failed", exc_info=exc, extra={"member_id": str(member_id)})
        if failed:
            raise PurgeFailedError

    async def _purge_if_due(self, session: AsyncSession, member_id: uuid.UUID) -> None:
        repository = MembershipRepository(session)
        now = self._clock.now()
        member = await repository.get_member(member_id)
        if member is not None and member.gives_steps_time(now):
            steps = [name for _, name in await repository.due_steps(now, member_id)]
        else:  # A last try for each open step.
            steps = [s.step for s in await repository.list_steps(member_id, StepStatus.PENDING)]
        await repository.commit()
        for name in steps:
            await self._run_step(session, member_id, name)

        now = self._clock.now()
        member = await repository.lock_member(member_id)
        if member is None or not member.is_purge_due(now):
            await repository.rollback()
            return
        if member.gives_steps_time(now) and await repository.list_steps(
            member_id, StepStatus.PENDING
        ):
            await repository.rollback()
            logger.info("purge waits for a step", extra={"member_id": str(member_id)})
            return
        unfinished = await self._erase(session, member, now)
        # The last thing before the commit: without the entry, a restored backup would bring
        # the data back. If the commit fails, the next run purges the account again.
        await self._ledger.append(PurgeEntry(member_id, now))
        await repository.commit()
        logger.info("account purged", extra={"member_id": str(member_id)})
        for name in unfinished:
            logger.error(
                "purged before a deletion step was done",
                extra={"member_id": str(member_id), "step": name},
            )

    async def _erase(self, session: AsyncSession, member: Member, purged_at: datetime) -> list[str]:
        """Returns the steps that were still open."""
        repository = MembershipRepository(session)
        hashes: list[str] | None = None
        if await self._must_recognize(session, member.id):
            if self._pepper is None:
                raise PurgeFailedError
            hashes = [
                hash_subject(self._pepper, identity.provider, identity.subject)
                for identity in await repository.list_identities(member.id)
            ]
        for holder in self._holders:
            await holder.purge(session, member.id)
        unfinished = await repository.list_steps(member.id, StepStatus.PENDING)
        for step in unfinished:
            step.give_up(step.last_error or "purged first", purged_at)
            await self._audit_apple(session, step)
        await repository.delete_member_rows(member.id)
        member.become_tombstone(purged_at, hashes)
        await repository.flush()
        return [step.step for step in unfinished]

    async def _must_recognize(self, session: AsyncSession, member_id: uuid.UUID) -> bool:
        for holder in self._holders:
            if holder.must_recognize and await holder.must_recognize(session, member_id):
                return True
        return False

    async def replay_purges(self, session: AsyncSession) -> int:
        """After a restore: purge again every account in the ledger, whatever its status in
        the backup, and then the deletions that are due. Returns how many came back."""
        repository, replayed = MembershipRepository(session), 0
        for entry in await self._ledger.entries():
            member = await repository.lock_member(entry.user_id)
            if member is not None and member.status is not MemberStatus.PURGED:
                await self._erase(session, member, entry.purged_at)
                replayed += 1
            await repository.commit()
        await self.purge_requested(session)
        return replayed

    # --- retention ----------------------------------------------------------------------

    async def forget_subject_hashes(self, session: AsyncSession) -> None:
        """They stay for a year at most, and only while a report needs them."""
        repository = MembershipRepository(session)
        for member_id in await repository.recognizable_tombstones():
            member = await repository.lock_member(member_id)
            if member is None or member.purged_at is None:
                continue
            is_old = self._clock.now() - member.purged_at >= SUBJECT_HASH_RETENTION
            if is_old or not await self._must_recognize(session, member_id):
                member.sso_subject_hashes = None
            await repository.commit()

    async def check_returning_member(
        self, session: AsyncSession, job: CheckReturningMember
    ) -> None:
        """Handler. A new account whose provider account is one that a purged, reported member
        used (ADR 0009) points at that tombstone, and coordinators are told. Does nothing the
        second time."""
        if self._pepper is None:
            return  # Then no tombstone keeps hashes either (`_erase`).
        repository = MembershipRepository(session)
        member = await repository.lock_member(job.member_id)
        if member is None or member.status is MemberStatus.PURGED or member.recognized_as:
            return
        for identity in await repository.list_identities(member.id):
            subject_hash = hash_subject(self._pepper, identity.provider, identity.subject)
            if tombstone_id := await repository.find_recognized(subject_hash):
                member.recognized_as = tombstone_id
                await repository.publish(
                    [ReturningMemberRecognized(member_id=member.id, tombstone_id=tombstone_id)]
                )
                logger.info(
                    "returning reported member recognized",
                    extra={"member_id": str(member.id), "tombstone_id": str(tombstone_id)},
                )
                return

    async def delete_expired_sessions(self, session: AsyncSession) -> None:
        await MembershipRepository(session).delete_expired_admin_sessions(self._clock.now())
        count = await MembershipRepository(session).delete_expired_refresh_tokens(self._clock.now())
        if count:
            logger.info("expired refresh tokens deleted", extra={"rows": count})


# --- blocks and reports as personal data (ADR 0009) -------------------------------------


async def _export_safety(session: AsyncSession, member_id: uuid.UUID) -> dict[str, Any]:
    """The member's own blocks and reports. Reports about them stay with the coordinators."""
    repository = MembershipRepository(session)
    export = SafetyExport(
        blocks=[
            BlockExport(member_id=b.blocked_id, blocked_at=b.created_at)
            for b in await repository.blocks_by(member_id)
        ],
        reports=[
            ReportExport.model_validate(r) for r in await repository.reports_filed_by(member_id)
        ],
    )
    return export.model_dump(mode="json")


async def _purge_safety(session: AsyncSession, member_id: uuid.UUID) -> None:
    """Blocks go with the member. Reports stay, linked to the tombstone, for a year from their
    filing: the safety of others is their basis (ADR 0009)."""
    await MembershipRepository(session).delete_blocks_of(member_id)


async def _is_reported(session: AsyncSession, member_id: uuid.UUID) -> bool:
    """An open or actioned report keeps the purged member recognizable (ADR 0009)."""
    return await MembershipRepository(session).is_recognizably_reported(member_id)


SAFETY_DATA = PersonalData(
    name="safety", export=_export_safety, purge=_purge_safety, must_recognize=_is_reported
)


async def forget_old_reports(session: AsyncSession) -> None:
    """Periodic task: reports, their details included, live a year (ADR 0009)."""
    before = _CLOCK.now() - REPORT_RETENTION
    count = await MembershipRepository(session).delete_reports_before(before)
    if count:
        logger.info("old reports deleted", extra={"rows": count})
