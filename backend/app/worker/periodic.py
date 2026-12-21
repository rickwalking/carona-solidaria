"""Runs the periodic tasks, one at a time and never next to a handler."""

import asyncio
import time
from collections.abc import Callable, Sequence

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.worker.alerts import Alerts
from app.worker.bounded import run_bounded
from app.worker.registry import PeriodicTask
from app.worker.timing import Timing


class PeriodicRunner:
    """The schedule lives in memory, so every task also runs when the worker starts."""

    def __init__(
        self,
        tasks: Sequence[PeriodicTask],
        sessionmaker: async_sessionmaker[AsyncSession],
        alerts: Alerts,
        timing: Timing,
        now: Callable[[], float] = time.monotonic,
    ) -> None:
        self._sessionmaker = sessionmaker
        self._alerts = alerts
        self._timing = timing
        self._now = now
        self._schedule = [(task, now()) for task in tasks]

    async def run_due(self, stop: asyncio.Event) -> None:
        for index, (task, due_at) in enumerate(self._schedule):
            if self._now() >= due_at and not stop.is_set():
                self._schedule[index] = (task, self._now() + task.interval.total_seconds())
                await self._run(task)

    async def _run(self, task: PeriodicTask) -> None:
        key = f"task:{task.name}"
        try:
            await run_bounded(
                self._run_and_commit(task), self._timing.handler_timeout, self._timing.cleanup
            )
        except Exception as exc:
            # One failing task must not stop the others or the consumer.
            self._alerts.report(key, "periodic task failed", exc=exc, task=task.name)
        else:
            self._alerts.clear(key)

    async def _run_and_commit(self, task: PeriodicTask) -> None:
        async with self._sessionmaker() as session:
            await task.run(session)
            await session.commit()
