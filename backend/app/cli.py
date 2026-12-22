"""Maintenance commands (`carona-cli` in the plan): `python -m app.cli <command>`."""

import argparse
import asyncio
import logging
from collections.abc import Sequence

import httpx

from app.core.db import create_engine, create_sessionmaker
from app.core.logging import configure_logging
from app.core.settings import WorkerSettings
from app.worker.subscriptions import build_deletion_tasks

logger = logging.getLogger(__name__)


async def replay_purges(settings: WorkerSettings) -> None:
    engine = create_engine(settings)
    try:
        async with httpx.AsyncClient() as http, create_sessionmaker(engine)() as session:
            replayed = await build_deletion_tasks(settings, http).replay_purges(session)
    finally:
        await engine.dispose()
    logger.info("purges replayed", extra={"accounts": replayed})


def main(arguments: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    commands = parser.add_subparsers(required=True)
    replay = commands.add_parser(
        "replay-purges",
        help="after restoring a backup and before starting the API or the worker: purge again"
        " every account in the purge ledger, and the deletions that are due",
    )
    replay.set_defaults(run=replay_purges)
    command = parser.parse_args(arguments).run
    settings = WorkerSettings()
    configure_logging(settings.log_level)
    # An error ends the command with a traceback and exit code 1.
    asyncio.run(command(settings))


if __name__ == "__main__":
    main()
