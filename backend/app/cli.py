"""Maintenance commands (`carona-cli` in the plan): `python -m app.cli <command>`."""

import argparse
import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable, Sequence

import httpx

from app.core.db import create_engine, create_sessionmaker
from app.core.logging import configure_logging
from app.core.settings import ProcessSettings, WorkerSettings
from app.modules.membership.service import create_first_admin
from app.shared.clock import SystemClock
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


def create_admin(member_id: uuid.UUID | None) -> Callable[[ProcessSettings], Awaitable[None]]:
    # Asked here, not taken as an argument: arguments end up in the shell history.
    phone = None if member_id else input("Phone of the member, as +55...: ").strip()

    async def run(settings: ProcessSettings) -> None:
        engine = create_engine(settings)
        try:
            async with create_sessionmaker(engine)() as session:
                created = await create_first_admin(
                    session, SystemClock(), member_id=member_id, phone=phone
                )
        finally:
            await engine.dispose()
        logger.info("first admin created", extra={"member_id": str(created)})

    return run


def main(arguments: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    commands = parser.add_subparsers(required=True)
    replay = commands.add_parser(
        "replay-purges",
        help="after restoring a backup and before starting the API or the worker: purge again"
        " every account in the purge ledger, and the deletions that are due",
    )
    replay.set_defaults(command=lambda _options: replay_purges, settings=WorkerSettings)
    admin = commands.add_parser(
        "create-admin",
        help="make a member who has registered in the app the first admin; it refuses while"
        " there is an active one, who can grant the role in the admin console",
    )
    admin.add_argument(
        "--member-id", type=uuid.UUID, help="instead of the phone number that it asks for"
    )
    # Not the worker's settings: this also runs in the API's container, without its secrets.
    admin.set_defaults(
        command=lambda options: create_admin(options.member_id), settings=ProcessSettings
    )
    options = parser.parse_args(arguments)
    command = options.command(options)
    settings = options.settings()
    configure_logging(settings.log_level)
    # An error ends the command with a traceback and exit code 1.
    asyncio.run(command(settings))


if __name__ == "__main__":
    main()
