"""Takes one message from a queue and sees it through: done, retried or dead-lettered."""

import asyncio
import logging
import traceback
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.shared.clock import Clock, SystemClock
from app.shared.events import Message
from app.shared.queues import Queue
from app.worker.bounded import end, run_bounded
from app.worker.registry import Registry, Subscription, UnknownMessageError
from app.worker.repository import MAX_READS, Failure, QueuedMessage, QueueRepository
from app.worker.timing import Timing

logger = logging.getLogger(__name__)


def describe_error(exc: BaseException) -> str:
    """Type and origin only: exception messages can embed personal data."""
    frames = traceback.extract_tb(exc.__traceback__)
    origin = f" at {Path(frames[-1].filename).name}:{frames[-1].lineno}" if frames else ""
    return f"{type(exc).__module__}.{type(exc).__qualname__}{origin}"


class Consumer:
    def __init__(
        self,
        sessionmaker: async_sessionmaker[AsyncSession],
        registry: Registry,
        timing: Timing,
        clock: Clock | None = None,
    ) -> None:
        self._sessionmaker = sessionmaker
        self._registry = registry
        self._timing = timing
        self._clock = clock or SystemClock()

    async def process_next(self, queue: Queue) -> bool:
        """Handle the oldest visible message. False if there is none."""
        async with self._sessionmaker.begin() as session:
            message = await QueueRepository(session).read(queue, self._timing.visibility)
        if message is None:
            return False

        ids = {"queue": queue, "msg_id": message.msg_id, "read_ct": message.read_ct}
        if message.read_ct > MAX_READS:
            async with self._sessionmaker.begin() as session:
                await QueueRepository(session).dead_letter(queue, message.msg_id)
            logger.warning("message dead-lettered", extra=ids)
            return True

        async with self._keep_hidden(message):
            failure = await self._handle(message)
        async with self._sessionmaker.begin() as session:
            repository = QueueRepository(session)
            if failure is None:
                await repository.delete(message)
                logger.info("message handled", extra=ids)
            else:
                retry_in = self._timing.backoff_after(message.read_ct)
                await repository.record_failure(message, failure, retry_in)
                logger.warning("message will be retried", extra=ids | {"retry_in": retry_in})
        return True

    @asynccontextmanager
    async def _keep_hidden(self, message: QueuedMessage) -> AsyncIterator[None]:
        renewal = asyncio.create_task(self._renew(message))
        try:
            yield
        finally:
            # Wait for it to end: a late renewal would overwrite the backoff.
            await end(renewal, cleanup_seconds=self._timing.cleanup)

    async def _renew(self, message: QueuedMessage) -> None:
        while True:
            await asyncio.sleep(self._timing.visibility_heartbeat)
            try:
                async with self._sessionmaker.begin() as session:
                    await QueueRepository(session).hide(message, self._timing.visibility)
            except Exception as exc:
                logger.warning(
                    "visibility renewal failed", exc_info=exc, extra={"msg_id": message.msg_id}
                )

    async def _handle(self, queued: QueuedMessage) -> Failure | None:
        """Run every handler, so that one that fails does not hold back the others."""
        try:
            message, subscriptions = self._registry.resolve(queued.body)
        except (UnknownMessageError, ValidationError) as exc:
            # Retried like any failure: a newer release may know the type.
            return self._failed(queued, None, exc)
        failure: Failure | None = None
        for subscription in subscriptions:
            try:
                await run_bounded(
                    self._run(subscription, message),
                    self._timing.handler_timeout,
                    self._timing.cleanup,
                )
            except Exception as exc:
                failure = self._failed(queued, subscription.name, exc)
        return failure

    async def _run(self, subscription: Subscription, message: Message) -> None:
        async with self._sessionmaker() as session:
            await subscription.handler(session, message)
            await session.commit()

    def _failed(self, queued: QueuedMessage, handler: str | None, exc: Exception) -> Failure:
        logger.warning(
            "message handler failed",
            exc_info=exc,
            extra={"queue": queued.queue, "msg_id": queued.msg_id, "handler": handler},
        )
        return Failure(describe_error(exc), handler, self._clock.now().isoformat())
