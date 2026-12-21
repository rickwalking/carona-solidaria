import asyncio

import asyncpg
import httpx

from alembic import command
from app.main import create_app
from tests.helpers.database import Database
from tests.helpers.http import client_for
from tests.helpers.settings import make_settings


async def test_ready_on_a_migrated_database(client: httpx.AsyncClient) -> None:
    response = await client.get("/ready")
    assert (response.status_code, response.json()) == (200, {"status": "ready"})


async def test_ready_follows_the_queues(empty_database: Database) -> None:
    """Runs the real session dependency, as the app role."""

    async def ready() -> tuple[int, str]:
        settings = make_settings(database_url=empty_database.url("carona_app"))
        async with client_for(create_app(settings)) as client:
            response = await client.get("/ready")
            assert (await client.get("/health")).status_code == 200
        body = response.json()
        return response.status_code, body.get("type", body["status"])

    assert (await ready())[0] == 503

    # Alembic's env.py starts its own event loop, so it needs its own thread.
    await asyncio.to_thread(command.upgrade, empty_database.alembic_config(), "head")
    assert await ready() == (200, "ready")

    connection = await asyncpg.connect(empty_database.dsn("carona_owner"))
    await connection.execute("SELECT pgmq.drop_queue('jobs_dlq')")
    await connection.close()
    assert await ready() == (503, "queues-missing")
