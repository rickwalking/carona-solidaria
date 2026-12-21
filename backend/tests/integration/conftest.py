"""One migrated database per run; every test runs in a transaction that is rolled back."""

from collections.abc import AsyncIterator, Iterator

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession, create_async_engine

from alembic import command
from app.core.db import create_engine, get_session
from app.main import create_app
from tests.helpers.database import Database, build_image, run_database
from tests.helpers.http import client_for
from tests.helpers.settings import make_settings


@pytest.fixture(scope="session")
def db_image() -> None:
    build_image()


@pytest.fixture(scope="session")
def database(db_image: None) -> Iterator[Database]:
    """The shared database, migrated to head."""
    with run_database() as running:
        command.upgrade(running.alembic_config(), "head")
        yield running


@pytest.fixture
def empty_database(db_image: None) -> Iterator[Database]:
    """A database of the test's own, not migrated yet."""
    with run_database() as running:
        yield running


@pytest.fixture(scope="session")
async def app_engine(database: Database) -> AsyncIterator[AsyncEngine]:
    engine = create_engine(make_settings(database_url=database.url("carona_app")))
    yield engine
    await engine.dispose()


@pytest.fixture
async def db_session(app_engine: AsyncEngine) -> AsyncIterator[AsyncSession]:
    """A session as the app role. `commit()` only releases a savepoint."""
    async with app_engine.connect() as connection:
        transaction = await connection.begin()
        async with AsyncSession(
            connection, join_transaction_mode="create_savepoint", expire_on_commit=False
        ) as session:
            yield session
        await transaction.rollback()


@pytest.fixture
async def client(database: Database, db_session: AsyncSession) -> AsyncIterator[httpx.AsyncClient]:
    """The API sharing the test's session, so it sees the test's data."""
    app = create_app(make_settings(database_url=database.url("carona_app")))
    app.dependency_overrides[get_session] = lambda: db_session
    async with client_for(app) as http_client:
        yield http_client


@pytest.fixture
async def owner(database: Database) -> AsyncIterator[AsyncConnection]:
    """A connection as the migration role, rolled back at the end."""
    engine = create_async_engine(database.url("carona_owner"))
    async with engine.connect() as connection:
        yield connection
        await connection.rollback()
    await engine.dispose()
