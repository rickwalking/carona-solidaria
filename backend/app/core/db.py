"""Async engine and the per-request session."""

from collections.abc import AsyncIterator

from fastapi import Request
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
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


class SingleTransaction:
    """Put in `request.state.transaction` before the session exists, it makes the session's
    `commit()` release a savepoint only. The request then commits once, here."""

    _held: tuple[AsyncSession, AsyncConnection] | None = None

    def hold(self, session: AsyncSession, connection: AsyncConnection) -> None:
        self._held = session, connection

    async def commit(self) -> None:
        """Keep what the services committed. The rest is lost, as on any other request."""
        if self._held is not None:
            session, connection = self._held
            await session.rollback()
            await connection.commit()


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    """One session per request. Services commit; anything left open is rolled back."""
    sessionmaker: async_sessionmaker[AsyncSession] = request.app.state.sessionmaker
    transaction: SingleTransaction | None = getattr(request.state, "transaction", None)
    if transaction is None:
        async with sessionmaker() as session:
            yield session
        return
    engine: AsyncEngine = request.app.state.engine
    async with engine.connect() as connection:
        await connection.begin()
        async with sessionmaker(
            bind=connection, join_transaction_mode="create_savepoint"
        ) as session:
            transaction.hold(session, connection)
            yield session
