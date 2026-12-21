"""Built-in periodic tasks: dead-letter sweeper and queue alerts."""

import logging
from datetime import timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from app.shared.queues import DEAD_LETTER_QUEUES
from app.worker.alerts import Alerts
from app.worker.registry import Registry
from app.worker.repository import QueueRepository

MAX_QUEUE_AGE_SECONDS = 15 * 60
logger = logging.getLogger(__name__)


async def sweep_dead_letters(session: AsyncSession) -> None:
    """Move what the consumer missed, for example because it died before the move."""
    repository = QueueRepository(session)
    for queue in DEAD_LETTER_QUEUES:
        for msg_id in await repository.exhausted(queue):
            if await repository.dead_letter(queue, msg_id):
                logger.warning("message dead-lettered", extra={"queue": queue, "msg_id": msg_id})


async def check_queues(session: AsyncSession, alerts: Alerts) -> None:
    """Alert on old messages and on dead letters. Changes nothing."""
    repository = QueueRepository(session)
    for queue, dead_letters in DEAD_LETTER_QUEUES.items():
        age = (await repository.stats(queue)).oldest_age_seconds
        if age > MAX_QUEUE_AGE_SECONDS:
            alerts.report(f"age:{queue}", "queue is too old", queue=queue, age_seconds=age)
        else:
            alerts.clear(f"age:{queue}")

        length = (await repository.stats(dead_letters)).length
        if length:
            alerts.report(
                f"dlq:{queue}", "dead-letter queue is not empty", queue=dead_letters, length=length
            )
        else:
            alerts.clear(f"dlq:{queue}")


def register_maintenance(registry: Registry, alerts: Alerts, interval: timedelta) -> None:
    async def check(session: AsyncSession) -> None:
        await check_queues(session, alerts)

    registry.every(interval, "sweep-dead-letters", sweep_dead_letters)
    registry.every(interval, "check-queues", check)
