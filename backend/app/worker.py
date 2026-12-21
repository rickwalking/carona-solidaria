"""Worker entry point: `python -m app.worker`.

Only the process skeleton: it waits until the database and the queues are ready, then
idles until it is told to stop. CS-005 adds the consumer loop, the single-instance lock,
the periodic tasks and the heartbeat row.
"""

import asyncio
import logging
import signal

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.db import create_engine, create_sessionmaker
from app.core.logging import configure_logging
from app.core.sentry import init_sentry
from app.core.settings import Settings
from app.core.system.repository import SystemRepository
from app.core.system.service import NotReadyError, check_ready

RETRY_SECONDS = 2.0
logger = logging.getLogger(__name__)


async def wait_until_ready(
    sessionmaker: async_sessionmaker[AsyncSession], stop: asyncio.Event, retry_seconds: float
) -> bool:
    """Poll readiness. Returns False when asked to stop first."""
    while not stop.is_set():
        try:
            async with sessionmaker() as session:
                await check_ready(SystemRepository(session))
        except NotReadyError:
            try:
                await asyncio.wait_for(stop.wait(), retry_seconds)
            except TimeoutError:
                continue
        else:
            return True
    return False


async def run(
    settings: Settings, stop: asyncio.Event, retry_seconds: float = RETRY_SECONDS
) -> None:
    engine = create_engine(settings)
    try:
        if await wait_until_ready(create_sessionmaker(engine), stop, retry_seconds):
            logger.info("worker ready")
            await stop.wait()
    finally:
        await engine.dispose()
    logger.info("worker stopped")


async def _main() -> None:
    settings = Settings()
    configure_logging(settings.log_level)
    init_sentry(settings)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(signum, stop.set)
    await run(settings, stop)


if __name__ == "__main__":
    asyncio.run(_main())
