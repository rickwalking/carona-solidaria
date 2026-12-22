"""Dead letters in the admin console: list, replay, discard (plan section 4b, DDD-6)."""

import uuid
from collections.abc import Sequence
from datetime import timedelta
from http import HTTPStatus
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.system.audit import AuditAction, AuditTarget, Change
from app.shared.clock import SystemClock
from app.shared.queues import DEAD_LETTER_QUEUES, Queue
from app.worker.repository import DeadLetter, QueueRepository

LIST_LIMIT = 100
ARCHIVE_RETENTION = timedelta(days=90)
_SOURCES = {dead: source for source, dead in DEAD_LETTER_QUEUES.items()}


class DeadLetterNotFoundError(AppError):
    """Somebody replayed or discarded it already."""

    status = HTTPStatus.NOT_FOUND
    code = "dead-letter-not-found"


def _event_id(body: Any) -> uuid.UUID | None:
    """The message's own id. A malformed message has none."""
    try:
        return uuid.UUID(body["data"]["event_id"])
    except KeyError, TypeError, ValueError, AttributeError:
        return None


class DeadLetterService:
    def __init__(self, session: AsyncSession) -> None:
        self._session, self._repository = session, QueueRepository(session)

    async def list_all(self) -> Sequence[DeadLetter]:
        return [
            letter
            for queue in DEAD_LETTER_QUEUES.values()
            for letter in await self._repository.list_dead_letters(queue, LIST_LIMIT)
        ]

    async def replay(self, queue: Queue, msg_id: int) -> Change:
        """Send the message to its queue again, as new: handlers are idempotent."""
        self._check(queue)
        taken = await self._repository.take(queue, msg_id)
        if taken is None:
            raise DeadLetterNotFoundError
        await self._repository.send(_SOURCES[queue], taken[0])
        await self._session.commit()
        return self._change(AuditAction.DEAD_LETTER_REPLAYED, queue, msg_id, taken[0])

    async def discard(self, queue: Queue, msg_id: int) -> Change:
        """Archive the message. The archive keeps it for 90 days."""
        self._check(queue)
        found = await self._repository.body(queue, msg_id)
        if found is None or not await self._repository.archive(queue, msg_id):
            raise DeadLetterNotFoundError
        await self._session.commit()
        return self._change(AuditAction.DEAD_LETTER_DISCARDED, queue, msg_id, found[0])

    @staticmethod
    def _check(queue: Queue) -> None:
        if queue not in _SOURCES:  # Never touch the live queues from here.
            raise DeadLetterNotFoundError

    @staticmethod
    def _change(action: AuditAction, queue: Queue, msg_id: int, body: Any) -> Change:
        return Change(
            action,
            AuditTarget.MESSAGE,
            _event_id(body),
            before={"queue": queue, "message_number": msg_id},
        )


async def purge_discarded(session: AsyncSession) -> None:
    """Periodic task: discarded messages are kept for 90 days."""
    before = SystemClock().now() - ARCHIVE_RETENTION
    for queue in DEAD_LETTER_QUEUES.values():
        await QueueRepository(session).purge_archive(queue, before)
