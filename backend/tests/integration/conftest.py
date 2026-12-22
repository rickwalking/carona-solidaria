"""One migrated database per run; every test runs in a transaction that is rolled back."""

from collections.abc import AsyncIterator, Iterator

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession, create_async_engine

from alembic import command
from app.core.db import create_engine, get_session
from app.main import create_app
from app.modules.membership.deps import ApprovedUser
from tests.helpers.admin import Console, open_console
from tests.helpers.api import Api
from tests.helpers.database import Database, build_image, run_database
from tests.helpers.http import client_for
from tests.helpers.providers import make_auth_settings
from tests.helpers.rides import Rides, rides_on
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


@pytest.fixture
async def rides(database: Database, app_engine: AsyncEngine) -> AsyncIterator[Rides]:
    """The API with real commits, an event tomorrow, and helpers to arrange rides."""
    async with rides_on(database, app_engine) as rides:
        yield rides


@pytest.fixture
async def api(database: Database, db_session: AsyncSession) -> AsyncIterator[Api]:
    app = create_app(make_auth_settings(database_url=database.url("carona_app")))

    async def member_only(member: ApprovedUser) -> dict[str, str]:
        return {"id": str(member.id)}

    async def session() -> AsyncIterator[AsyncSession]:
        yield db_session
        await db_session.rollback()  # As in production: what was not committed is lost.

    app.add_api_route("/api/v1/member-only", member_only)
    app.dependency_overrides[get_session] = session
    async with client_for(app) as client:
        yield Api(app, client, db_session)


@pytest.fixture
async def console(database: Database, app_engine: AsyncEngine) -> AsyncIterator[Console]:
    async with open_console(database, app_engine) as opened:
        yield opened
