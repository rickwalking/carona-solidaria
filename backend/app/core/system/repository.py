"""Readiness and idempotency-key queries."""

import uuid
from datetime import timedelta
from typing import Any

from sqlalchemy import delete, func, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.system.models import IdempotencyKey, WorkerHeartbeat

IDEMPOTENCY_KEY_TTL = timedelta(hours=24)
# How long a repeated request waits for the first one. The app gives up after 15 seconds.
IN_PROGRESS_WAIT_SECONDS = 5
_LOCK_NOT_AVAILABLE = "55P03"


class SystemRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def queue_names(self) -> set[str]:
        result = await self._session.execute(text("SELECT queue_name FROM pgmq.list_queues()"))
        return set(result.scalars())

    async def worker_heartbeat_age(self) -> float | None:
        """Seconds since the last beat, by the database clock. None if there was none."""
        age = func.extract("epoch", func.clock_timestamp() - WorkerHeartbeat.beat_at)
        seconds = await self._session.scalar(select(age))
        return None if seconds is None else float(seconds)


class IdempotencyRepository:
    """Expiry follows the database clock, like the rows' `created_at`."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def reserve(self, member_id: uuid.UUID, key: str, request_hash: bytes) -> bool | None:
        """Take a new or expired key. False if it was used already, None if the request that
        is using it did not end in time. Waiting for that request is what the row lock does.
        """
        fresh = {
            "request_hash": request_hash,
            "response_status": 0,
            "response_body": None,
            "created_at": func.now(),
        }
        statement = (
            insert(IdempotencyKey)
            .values(user_id=member_id, key=key, **fresh)
            .on_conflict_do_update(
                index_elements=["user_id", "key"],
                set_=fresh,
                where=IdempotencyKey.created_at <= func.now() - IDEMPOTENCY_KEY_TTL,
            )
            .returning(IdempotencyKey.key)
        )
        await self._session.execute(
            select(func.set_config("lock_timeout", f"{IN_PROGRESS_WAIT_SECONDS}s", True))
        )
        try:
            reserved = await self._session.scalar(statement)
        except DBAPIError as exc:
            await self._session.rollback()
            if getattr(exc.orig, "sqlstate", None) == _LOCK_NOT_AVAILABLE:
                return None
            raise
        await self._session.execute(text("SET LOCAL lock_timeout TO DEFAULT"))
        # The caller runs in a `SingleTransaction`: this keeps the key if a service rolls back.
        await self._session.commit()
        return reserved is not None

    async def get(self, member_id: uuid.UUID, key: str) -> IdempotencyKey:
        return await self._session.get_one(IdempotencyKey, (member_id, key), populate_existing=True)

    async def complete(self, member_id: uuid.UUID, key: str, status: int, body: Any) -> None:
        """Store the answer. What the service left uncommitted is lost, as without a key."""
        await self._session.rollback()
        await self._session.execute(
            update(IdempotencyKey)
            .where(IdempotencyKey.user_id == member_id, IdempotencyKey.key == key)
            .values(response_status=status, response_body=body)
        )
        await self._session.commit()

    async def release(self, member_id: uuid.UUID, key: str) -> None:
        await self._session.rollback()
        await self._session.execute(
            delete(IdempotencyKey).where(
                IdempotencyKey.user_id == member_id, IdempotencyKey.key == key
            )
        )
        await self._session.commit()

    async def list_answers(self, member_id: uuid.UUID) -> list[IdempotencyKey]:
        return list(
            await self._session.scalars(
                select(IdempotencyKey)
                .where(IdempotencyKey.user_id == member_id)
                .order_by(IdempotencyKey.created_at)
                .execution_options(populate_existing=True)
            )
        )

    async def purge_member(self, member_id: uuid.UUID) -> None:
        await self._session.execute(
            delete(IdempotencyKey).where(IdempotencyKey.user_id == member_id)
        )

    async def purge_expired(self) -> None:
        await self._session.execute(
            delete(IdempotencyKey).where(
                IdempotencyKey.created_at <= func.now() - IDEMPOTENCY_KEY_TTL
            )
        )
