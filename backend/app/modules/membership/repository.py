"""Membership queries."""

import uuid
from datetime import datetime

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.identity import Provider
from app.modules.membership.models import Identity, Member, RefreshToken


class MembershipRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def commit(self) -> None:
        await self._session.commit()

    async def flush(self) -> None:
        await self._session.flush()

    async def get_member(self, member_id: uuid.UUID) -> Member | None:
        return await self._session.get(Member, member_id, populate_existing=True)

    async def lock_member(self, member_id: uuid.UUID) -> Member | None:
        """The member as of the lock. Every change to a member or to their sessions takes
        it first, so they are serialized per member.

        `FOR NO KEY UPDATE`: it conflicts with the `FOR SHARE` ride guards (plan section 4)
        but not with foreign-key checks.
        """
        return await self._session.get(
            Member, member_id, populate_existing=True, with_for_update={"key_share": True}
        )

    async def find_identity(self, provider: Provider, subject: str) -> Identity | None:
        return await self._session.scalar(
            select(Identity).where(Identity.provider == provider, Identity.subject == subject)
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
