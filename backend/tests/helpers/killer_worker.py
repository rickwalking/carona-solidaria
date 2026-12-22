"""A worker whose handler kills the process, like an out-of-memory kill would.

Run as `python -m tests.helpers.killer_worker <database url>`.
"""

import asyncio
import os
import sys

from sqlalchemy.ext.asyncio import AsyncSession

from app.worker import process
from app.worker.registry import Registry
from tests.helpers.messages import SomethingHappened
from tests.helpers.settings import make_settings

EXIT_CODE = 9


async def die(session: AsyncSession, message: SomethingHappened) -> None:
    os._exit(EXIT_CODE)


if __name__ == "__main__":
    registry = Registry()
    registry.subscribe(SomethingHappened, die)
    asyncio.run(process.run(make_settings(database_url=sys.argv[1]), asyncio.Event(), registry))
