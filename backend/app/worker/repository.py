"""The worker's queries: pgmq, the single-instance lock and the heartbeat row."""

import dataclasses
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    DateTime,
    Integer,
    TableClause,
    cast,
    column,
    delete,
    func,
    literal,
    select,
    table,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.system.models import WorkerHeartbeat
from app.shared.queues import DEAD_LETTER_QUEUES, Queue

# Only a message read more often than this is dead-lettered. Age never is a reason.
MAX_READS = 5
SWEEP_LIMIT = 100
# Any constant works, as long as nothing else in this database locks on it.
WORKER_LOCK_KEY = 0x6361726F6E61

_READ = text(
    "SELECT msg_id, read_ct, message FROM pgmq.read(:queue, CAST(:visibility AS integer), 1)"
).columns(message=JSONB)


@dataclass(frozen=True, slots=True)
class QueuedMessage:
    queue: Queue
    msg_id: int
    read_ct: int
    body: Any


@dataclass(frozen=True, slots=True)
class Failure:
    """Kept in the message's headers. Never holds the exception message (ADR 0009)."""

    last_error: str
    handler: str | None
    failed_at: str


@dataclass(frozen=True, slots=True)
class QueueStats:
    length: int
    oldest_age_seconds: int


@dataclass(frozen=True, slots=True)
class DeadLetter:
    """A message in a dead-letter queue. The headers may miss any of the fields."""

    queue: Queue
    msg_id: int
    body: Any
    headers: dict[str, Any]
    enqueued_at: datetime


def queue_table(queue: Queue) -> TableClause:
    return table(
        f"q_{queue.value}",
        column("msg_id", BigInteger),
        column("read_ct", Integer),
        column("enqueued_at", DateTime(timezone=True)),
        column("vt", DateTime(timezone=True)),
        column("message", JSONB),
        column("headers", JSONB),
        schema="pgmq",
    )


class QueueRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def read(self, queue: Queue, visibility: int) -> QueuedMessage | None:
        """The oldest visible message, hidden from other reads for `visibility` seconds.

        One at a time: `read` counts as a delivery, so a batch would also count one for the
        messages waiting behind a message that kills the process.
        """
        result = await self._session.execute(
            _READ, {"queue": queue.value, "visibility": visibility}
        )
        row = result.one_or_none()
        return None if row is None else QueuedMessage(queue, row.msg_id, row.read_ct, row.message)

    async def delete(self, message: QueuedMessage) -> None:
        await self._session.execute(
            select(func.pgmq.delete(message.queue.value, cast(message.msg_id, BigInteger)))
        )

    async def hide(self, message: QueuedMessage, seconds: int) -> None:
        """Make the message visible again in `seconds` from now."""
        await self._session.execute(
            text(
                "SELECT msg_id FROM pgmq.set_vt("
                ":queue, CAST(:msg_id AS bigint), CAST(:seconds AS integer))"
            ),
            {"queue": message.queue.value, "msg_id": message.msg_id, "seconds": seconds},
        )

    async def record_failure(self, message: QueuedMessage, failure: Failure, retry_in: int) -> None:
        """Back off, and leave the error on the message for the dead-letter queue."""
        messages = queue_table(message.queue)
        headers = func.coalesce(messages.c.headers, cast({}, JSONB))
        await self._session.execute(
            update(messages)
            .where(messages.c.msg_id == message.msg_id)
            .values(headers=headers.concat(cast(dataclasses.asdict(failure), JSONB)))
        )
        await self.hide(message, retry_in)

    async def exhausted(self, queue: Queue) -> list[int]:
        messages = queue_table(queue)
        result = await self._session.scalars(
            select(messages.c.msg_id)
            .where(messages.c.read_ct > MAX_READS)
            .order_by(messages.c.msg_id)
            .limit(SWEEP_LIMIT)
        )
        return list(result)

    async def dead_letter(self, queue: Queue, msg_id: int) -> bool:
        """Move a message to the dead-letter queue. The body is unchanged, so it can be
        replayed; the headers say what happened. False if there was nothing to move."""
        messages = queue_table(queue)
        result = await self._session.execute(
            delete(messages)
            .where(messages.c.msg_id == msg_id, messages.c.read_ct > MAX_READS)
            .returning(
                messages.c.message, messages.c.headers, messages.c.read_ct, messages.c.enqueued_at
            )
        )
        row = result.one_or_none()
        if row is None:
            return False
        headers = {
            # No failure recorded: the worker died every time.
            "last_error": "worker stopped while handling the message",
            "handler": None,
            "failed_at": None,
            **(row.headers or {}),
            "source_msg_id": msg_id,
            "read_ct": row.read_ct,
            "enqueued_at": row.enqueued_at.isoformat(),
        }
        await self._session.execute(
            select(
                func.pgmq.send(
                    DEAD_LETTER_QUEUES[queue].value,
                    cast(literal(row.message, JSONB), JSONB),
                    cast(headers, JSONB),
                )
            )
        )
        return True

    # --- dead letters, for the admin console --------------------------------------------

    async def list_dead_letters(self, queue: Queue, limit: int) -> Sequence[DeadLetter]:
        """The newest first. Reading them this way does not hide them."""
        messages = queue_table(queue)
        result = await self._session.execute(
            select(
                messages.c.msg_id, messages.c.message, messages.c.headers, messages.c.enqueued_at
            )
            .order_by(messages.c.msg_id.desc())
            .limit(limit)
        )
        return [
            DeadLetter(queue, row.msg_id, row.message, row.headers or {}, row.enqueued_at)
            for row in result
        ]

    async def take(self, queue: Queue, msg_id: int) -> tuple[Any] | None:
        """Remove a message and return its body, in a tuple because a body can be null. Of two
        callers at once, only one gets it."""
        messages = queue_table(queue)
        result = await self._session.execute(
            delete(messages).where(messages.c.msg_id == msg_id).returning(messages.c.message)
        )
        row = result.one_or_none()
        return None if row is None else (row.message,)

    async def send(self, queue: Queue, body: Any) -> None:
        await self._session.execute(
            select(func.pgmq.send(queue.value, cast(literal(body, JSONB), JSONB)))
        )

    async def body(self, queue: Queue, msg_id: int) -> tuple[Any] | None:
        messages = queue_table(queue)
        result = await self._session.execute(
            select(messages.c.message).where(messages.c.msg_id == msg_id)
        )
        row = result.one_or_none()
        return None if row is None else (row.message,)

    async def archive(self, queue: Queue, msg_id: int) -> bool:
        """Move the message to the queue's archive. False if it is not there any more."""
        return bool(
            await self._session.scalar(
                select(func.pgmq.archive(queue.value, cast(msg_id, BigInteger)))
            )
        )

    async def purge_archive(self, queue: Queue, before: datetime) -> None:
        archive = table(
            f"a_{queue.value}", column("archived_at", DateTime(timezone=True)), schema="pgmq"
        )
        await self._session.execute(delete(archive).where(archive.c.archived_at < before))

    async def stats(self, queue: Queue) -> QueueStats:
        result = await self._session.execute(
            text("SELECT queue_length, oldest_msg_age_sec FROM pgmq.metrics(:queue)"),
            {"queue": queue.value},
        )
        row = result.one()
        return QueueStats(row.queue_length, row.oldest_msg_age_sec or 0)


class InstanceRepository:
    """Runs on the one connection that holds the lock for as long as the worker runs."""

    def __init__(self, connection: AsyncConnection) -> None:
        self._connection = connection

    async def try_lock(self) -> bool:
        # If this process or its network vanishes without closing the connection, Postgres
        # keeps the lock until it notices: with these, after about 30 seconds.
        for name, value in (
            ("tcp_keepalives_idle", "15"),
            ("tcp_keepalives_interval", "5"),
            ("tcp_keepalives_count", "3"),
            ("tcp_user_timeout", "30000"),
        ):
            await self._connection.execute(select(func.set_config(name, value, False)))
        return bool(
            await self._connection.scalar(select(func.pg_try_advisory_lock(WORKER_LOCK_KEY)))
        )

    async def beat(self) -> None:
        now = func.clock_timestamp()
        await self._connection.execute(
            insert(WorkerHeartbeat)
            .values(id=1, beat_at=now)
            .on_conflict_do_update(index_elements=["id"], set_={"beat_at": now})
        )
