"""Readiness queries."""

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.system.models import WorkerHeartbeat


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
