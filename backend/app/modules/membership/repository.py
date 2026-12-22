"""Membership queries."""

import uuid
from collections.abc import Collection, Iterable, Sequence
from datetime import datetime

from sqlalchemy import delete, exists, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.identity import Provider
from app.modules.membership.events import ContinueDeletion
from app.modules.membership.models import (
    PENDING_LIFETIME,
    Consent,
    DeletionStep,
    Identity,
    Member,
    MemberBlock,
    MemberStatus,
    RefreshToken,
    StepStatus,
)
from app.shared.events import Message, dead_letter, publish


class MembershipRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def commit(self) -> None:
        await self._session.commit()

    async def flush(self) -> None:
        await self._session.flush()

    async def publish(self, messages: Iterable[Message]) -> None:
        await publish(self._session, messages)

    async def list_members(self, member_ids: Collection[uuid.UUID]) -> Sequence[Member]:
        members = await self._session.scalars(select(Member).where(Member.id.in_(member_ids)))
        return members.all()

    async def lock_members(self, member_ids: Collection[uuid.UUID]) -> Sequence[Member]:
        """The members as of a `FOR NO KEY UPDATE` lock, taken in id order (plan section 4)."""
        members = await self._session.scalars(
            select(Member)
            .where(Member.id.in_(member_ids))
            .order_by(Member.id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
        return members.all()

    async def has_block(self, one: uuid.UUID, other: uuid.UUID) -> bool:
        """In either direction."""
        pair = or_(
            (MemberBlock.blocker_id == one) & (MemberBlock.blocked_id == other),
            (MemberBlock.blocker_id == other) & (MemberBlock.blocked_id == one),
        )
        return bool(await self._session.scalar(select(exists().where(pair))))

    async def blocked_with(self, member_id: uuid.UUID) -> set[uuid.UUID]:
        """Everybody the member blocked or was blocked by."""
        rows = await self._session.execute(
            select(MemberBlock.blocker_id, MemberBlock.blocked_id).where(
                (MemberBlock.blocker_id == member_id) | (MemberBlock.blocked_id == member_id)
            )
        )
        return {one if other == member_id else other for one, other in rows}

    async def get_member(self, member_id: uuid.UUID) -> Member | None:
        return await self._session.get(Member, member_id, populate_existing=True)

    async def lock_member(self, member_id: uuid.UUID) -> Member | None:
        """The member as of the lock. Every change to a member or to their sessions takes
        it first, so they are serialized per member.

        `FOR NO KEY UPDATE`: it conflicts with the lock of the ride guards (plan section 4)
        but not with foreign-key checks.
        """
        return await self._session.get(
            Member, member_id, populate_existing=True, with_for_update={"key_share": True}
        )

    async def find_identity(self, provider: Provider, subject: str) -> Identity | None:
        return await self._session.scalar(
            select(Identity)
            .where(Identity.provider == provider, Identity.subject == subject)
            .execution_options(populate_existing=True)
        )

    async def add_member(self, member: Member, identity: Identity) -> bool:
        """False when a concurrent first sign-in already created this identity."""
        try:
            async with self._session.begin_nested():
                self._session.add(member)
                await self._session.flush()
                identity.user_id = member.id
                self._session.add(identity)
        except IntegrityError:
            return False
        return True

    def add_refresh_token(self, token: RefreshToken) -> None:
        self._session.add(token)

    async def find_refresh_token(self, token_hash: bytes) -> RefreshToken | None:
        return await self._session.scalar(
            select(RefreshToken)
            .where(RefreshToken.token_hash == token_hash)
            .execution_options(populate_existing=True)
        )

    async def revoke_family(self, family_id: uuid.UUID, now: datetime) -> bool:
        """True if the family was still live."""
        revoked = await self._session.execute(
            update(RefreshToken)
            .where(RefreshToken.family_id == family_id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now)
            .returning(RefreshToken.id)
        )
        return bool(revoked.all())

    async def revoke_all_families(self, member_id: uuid.UUID, now: datetime) -> None:
        await self._session.execute(
            update(RefreshToken)
            .where(RefreshToken.user_id == member_id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now)
        )

    async def rollback(self) -> None:
        await self._session.rollback()

    async def list_refresh_tokens(self, member_id: uuid.UUID) -> list[RefreshToken]:
        return list(
            await self._session.scalars(
                select(RefreshToken)
                .where(RefreshToken.user_id == member_id)
                .order_by(RefreshToken.created_at)
            )
        )

    async def delete_expired_refresh_tokens(self, now: datetime) -> int:
        deleted = await self._session.execute(
            delete(RefreshToken).where(RefreshToken.expires_at <= now).returning(RefreshToken.id)
        )
        return len(deleted.all())

    async def list_identities(self, member_id: uuid.UUID) -> list[Identity]:
        return list(
            await self._session.scalars(
                select(Identity)
                .where(Identity.user_id == member_id)
                .order_by(Identity.created_at)
                .execution_options(populate_existing=True)
            )
        )

    async def forget_apple_token(self, refresh_token_enc: str) -> None:
        """Only this one: a sign-in may have stored a newer token meanwhile."""
        await self._session.execute(
            update(Identity)
            .where(Identity.apple_refresh_token_enc == refresh_token_enc)
            .values(apple_refresh_token_enc=None)
        )

    # --- deletion -----------------------------------------------------------------------

    async def add_steps(self, steps: list[DeletionStep]) -> None:
        self._session.add_all(steps)
        await self._session.flush()

    async def lock_step(self, member_id: uuid.UUID, step: str) -> DeletionStep | None:
        return await self._session.get(
            DeletionStep, (member_id, step), populate_existing=True, with_for_update=True
        )

    async def list_steps(self, member_id: uuid.UUID, status: StepStatus) -> list[DeletionStep]:
        return list(
            await self._session.scalars(
                select(DeletionStep)
                .where(DeletionStep.member_id == member_id, DeletionStep.status == status)
                .order_by(DeletionStep.step)
                .execution_options(populate_existing=True)
                .with_for_update()
            )
        )

    async def delete_steps(self, member_id: uuid.UUID) -> None:
        await self._session.execute(delete(DeletionStep).where(DeletionStep.member_id == member_id))

    async def due_steps(
        self, now: datetime, member_id: uuid.UUID | None = None
    ) -> list[tuple[uuid.UUID, str]]:
        due = select(DeletionStep.member_id, DeletionStep.step).where(
            DeletionStep.status == StepStatus.PENDING, DeletionStep.next_attempt_at <= now
        )
        if member_id is not None:
            due = due.where(DeletionStep.member_id == member_id)
        rows = await self._session.execute(
            due.order_by(DeletionStep.next_attempt_at, DeletionStep.step)
        )
        return [(row.member_id, row.step) for row in rows]

    async def expired_pending(self, now: datetime) -> list[uuid.UUID]:
        return list(
            await self._session.scalars(
                select(Member.id)
                .where(
                    Member.status == MemberStatus.PENDING,
                    Member.pending_since <= now - PENDING_LIFETIME,
                )
                .order_by(Member.pending_since)
            )
        )

    async def due_purges(self, now: datetime) -> list[uuid.UUID]:
        return list(
            await self._session.scalars(
                select(Member.id)
                .where(Member.status == MemberStatus.DELETION_REQUESTED, Member.purge_due_at <= now)
                .order_by(Member.purge_due_at)
            )
        )

    async def delete_member_rows(self, member_id: uuid.UUID) -> None:
        """Consents, identities and sessions. The `users` row stays as the tombstone."""
        for table in (Consent, Identity, RefreshToken):
            await self._session.execute(delete(table).where(table.user_id == member_id))

    async def recognizable_tombstones(self) -> list[uuid.UUID]:
        return list(
            await self._session.scalars(
                select(Member.id).where(Member.sso_subject_hashes.is_not(None))
            )
        )

    async def dead_letter(
        self, job: ContinueDeletion, *, handler: str, last_error: str, failed_at: str
    ) -> None:
        await dead_letter(
            self._session, job, handler=handler, last_error=last_error, failed_at=failed_at
        )
