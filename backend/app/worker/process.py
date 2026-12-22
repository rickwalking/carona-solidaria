"""Lifecycle of the worker process."""

import asyncio
import logging
import os
import signal
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import timedelta

import httpx
import sentry_sdk
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.db import create_engine, create_sessionmaker
from app.core.logging import configure_logging
from app.core.sentry import init_sentry
from app.core.settings import ProcessSettings, WorkerSettings
from app.core.system.repository import SystemRepository
from app.core.system.service import NotReadyError, check_ready
from app.shared.queues import DEAD_LETTER_QUEUES
from app.worker.alerts import Alerts
from app.worker.bounded import WorkerStuckError, end
from app.worker.consumer import Consumer
from app.worker.maintenance import register_maintenance
from app.worker.periodic import PeriodicRunner
from app.worker.registry import Registry
from app.worker.repository import InstanceRepository
from app.worker.subscriptions import build_registry
from app.worker.timing import Timing

LOCK_QUERY_TIMEOUT_SECONDS = 10
logger = logging.getLogger(__name__)


class AnotherWorkerError(Exception):
    """The single-instance lock is taken."""


async def pause(stop: asyncio.Event, seconds: float) -> None:
    """Sleep, but wake up when asked to stop."""
    try:
        async with asyncio.timeout(seconds):
            await stop.wait()
    except TimeoutError:
        return


async def wait_until_ready(
    sessionmaker: async_sessionmaker[AsyncSession], stop: asyncio.Event, retry_seconds: float
) -> bool:
    """Poll readiness. Returns False when asked to stop first."""
    while not stop.is_set():
        try:
            async with sessionmaker() as session:
                await check_ready(SystemRepository(session))
        except NotReadyError:
            await pause(stop, retry_seconds)
        else:
            return True
    return False


@asynccontextmanager
async def single_instance(engine: AsyncEngine) -> AsyncIterator[InstanceRepository]:
    """Hold the advisory lock. Postgres releases it when this connection ends, so losing the
    connection means losing the right to run."""
    async with engine.connect() as connection:
        await connection.execution_options(isolation_level="AUTOCOMMIT")
        instance = InstanceRepository(connection)
        try:
            async with asyncio.timeout(LOCK_QUERY_TIMEOUT_SECONDS):
                if not await instance.try_lock():
                    raise AnotherWorkerError
            yield instance
        finally:
            # Close it for real: back in the pool, it would keep the lock.
            await connection.invalidate()


async def keep_beating(instance: InstanceRepository, interval: float) -> None:
    while True:
        async with asyncio.timeout(LOCK_QUERY_TIMEOUT_SECONDS):
            await instance.beat()
        await asyncio.sleep(interval)


async def consume(
    consumer: Consumer, periodic: PeriodicRunner, stop: asyncio.Event, poll_seconds: float
) -> None:
    """The one sequential loop: periodic tasks that are due, then a message per queue."""
    while not stop.is_set():
        await periodic.run_due(stop)
        found = False
        for queue in DEAD_LETTER_QUEUES:
            if not stop.is_set():
                found = await consumer.process_next(queue) or found
        if not found:
            await pause(stop, poll_seconds)


async def serve(
    instance: InstanceRepository,
    consumer: Consumer,
    periodic: PeriodicRunner,
    stop: asyncio.Event,
    timing: Timing,
) -> None:
    """Consume until told to stop. Raises when a beat finds the lock's connection broken."""
    consuming = asyncio.create_task(consume(consumer, periodic, stop, timing.poll))
    beating = asyncio.create_task(keep_beating(instance, timing.worker_heartbeat))
    stopping = asyncio.create_task(stop.wait())
    tasks = (consuming, beating, stopping)
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        if stop.is_set():
            # The loop ends after the message in hand. If it takes too long, the message
            # becomes visible again and the next worker handles it.
            await asyncio.wait(
                (consuming, beating),
                timeout=timing.shutdown_grace,
                return_when=asyncio.FIRST_COMPLETED,
            )
    finally:
        await end(*tasks, cleanup_seconds=timing.cleanup)
    for task in tasks:
        if not task.cancelled() and (error := task.exception()):
            raise error


async def run(
    settings: ProcessSettings,
    stop: asyncio.Event,
    registry: Registry,
    timing: Timing | None = None,
) -> None:
    """Run until `stop` is set. Raises `AnotherWorkerError` if a worker already runs."""
    timing = timing or Timing()
    alerts = Alerts()
    register_maintenance(registry, alerts, timedelta(seconds=timing.maintenance))
    engine = create_engine(settings)
    sessionmaker = create_sessionmaker(engine)
    consumer = Consumer(sessionmaker, registry, timing)
    periodic = PeriodicRunner(registry.tasks, sessionmaker, alerts, timing)
    interrupted_at: float | None = None
    try:
        while await wait_until_ready(sessionmaker, stop, timing.retry):
            try:
                async with single_instance(engine) as instance:
                    logger.info("worker ready")
                    await serve(instance, consumer, periodic, stop, timing)
            except AnotherWorkerError:
                # Right after an interruption the lock may still be our own old one.
                waited = None if interrupted_at is None else time.monotonic() - interrupted_at
                if waited is None or waited > timing.lock_retry:
                    raise
                await pause(stop, timing.retry)
            except (SQLAlchemyError, OSError) as exc:  # OSError includes TimeoutError
                # The database went away. Start over, lock included.
                interrupted_at = time.monotonic()
                alerts.report("interrupted", "worker interrupted", exc=exc)
                await pause(stop, timing.retry)
    finally:
        await engine.dispose()
    logger.info("worker stopped")


async def main() -> int:
    """Exit code: 0 when asked to stop, 1 when another worker is running or this one is stuck."""
    settings = WorkerSettings()
    configure_logging(settings.log_level)
    init_sentry(settings)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(signum, stop.set)
    try:
        async with httpx.AsyncClient() as http:
            await run(settings, stop, build_registry(settings, http))
    except AnotherWorkerError:
        logger.warning("another worker is running, exiting")
        return 1
    except WorkerStuckError:
        logger.error("worker is stuck, exiting")
        sentry_sdk.flush(timeout=2)
        # A normal exit would wait for the stuck task.
        os._exit(1)
    return 0
