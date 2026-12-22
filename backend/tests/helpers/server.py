"""The API with real commits, for tests about transactions and concurrency."""

import asyncio
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from app.core.access_tokens import AccessClaims
from app.modules.membership.models import Member
from app.shared.ids import new_id
from tests.helpers.database import Database

# Everything these tests commit. The other tests expect to find the tables empty.
CLEAN_UP = (
    "TRUNCATE users, church_events, idempotency_keys, pgmq.q_domain_events, pgmq.q_jobs,"
    " pgmq.q_domain_events_dlq, pgmq.q_jobs_dlq, pgmq.a_domain_events_dlq, pgmq.a_jobs_dlq CASCADE"
)
WAIT_SECONDS = 10


def access_token(app: FastAPI, member: Member) -> str:
    """A signed-in member, without going through a provider."""
    auth = app.state.auth
    token: str = auth.access_tokens.issue(AccessClaims(member.id, new_id()), auth.clock.now())
    return token


class Server:
    def __init__(self, app: FastAPI, client: httpx.AsyncClient, engine: AsyncEngine) -> None:
        self.app, self.client = app, client
        self.sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def add(self, *rows: object) -> None:
        async with self.sessions.begin() as session:
            for row in rows:
                session.add(row)
                await session.flush()

    async def scalar(self, statement: str) -> Any:
        async with self.sessions() as session:
            return await session.scalar(text(statement))

    async def execute(self, statement: str) -> None:
        async with self.sessions.begin() as session:
            await session.execute(text(statement))

    async def until_blocked(self, count: int = 1) -> None:
        """Wait until `count` connections wait for a lock."""
        deadline = time.monotonic() + WAIT_SECONDS
        waiting = (
            "SELECT count(*) FROM pg_stat_activity"
            " WHERE wait_event_type = 'Lock' AND datname = current_database()"
        )
        while await self.scalar(waiting) < count:
            assert time.monotonic() < deadline, "nothing waits for a lock"
            await asyncio.sleep(0.01)


@asynccontextmanager
async def clean_database(database: Database) -> AsyncIterator[None]:
    """Remove what the test committed."""
    try:
        yield
    finally:
        owner = create_async_engine(database.url("carona_owner"))
        async with owner.begin() as connection:
            await connection.execute(text(CLEAN_UP))
        await owner.dispose()
