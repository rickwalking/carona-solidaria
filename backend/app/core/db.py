"""Async engine and the per-request session."""

from collections.abc import AsyncIterator

from fastapi import Request
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.settings import ProcessSettings

CONNECT_TIMEOUT_SECONDS = 5


def create_engine(settings: ProcessSettings) -> AsyncEngine:
    """Build the engine. It connects lazily, so the app starts while the DB is down."""
    return create_async_engine(
        str(settings.database_url),
        pool_pre_ping=True,
        # Bind values (phones, coordinates) must not show up in errors or SQL logs.
        hide_parameters=True,
        connect_args={"timeout": CONNECT_TIMEOUT_SECONDS},
    )


def create_sessionmaker(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(engine, expire_on_commit=False)


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    """One session per request. Services commit; anything left open is rolled back."""
    sessionmaker: async_sessionmaker[AsyncSession] = request.app.state.sessionmaker
    async with sessionmaker() as session:
        yield session
