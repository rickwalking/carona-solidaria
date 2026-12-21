import asyncio

import asyncpg
import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from alembic import command
from app.main import create_app
from tests.helpers.database import Database
from tests.helpers.http import client_for
from tests.helpers.settings import make_settings


async def beat(session: AsyncSession, seconds_ago: int) -> None:
    await session.execute(
        text(
            "INSERT INTO worker_heartbeat VALUES (1, now() - make_interval(secs => :age))"
            " ON CONFLICT (id) DO UPDATE SET beat_at = excluded.beat_at"
        ),
        {"age": seconds_ago},
    )


async def test_ready_follows_the_worker_heartbeat(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    async def ready() -> tuple[int, str]:
        response = await client.get("/ready")
        return response.status_code, response.json().get("type", "ready")

    assert await ready() == (503, "worker-stale")
    await beat(db_session, seconds_ago=110)
    assert await ready() == (200, "ready")
    await beat(db_session, seconds_ago=130)
    assert await ready() == (503, "worker-stale")
    await beat(db_session, seconds_ago=0)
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
    assert await ready() == (503, "worker-stale")

    connection = await asyncpg.connect(empty_database.dsn("carona_owner"))
    await connection.execute("INSERT INTO worker_heartbeat VALUES (1, now())")
    assert await ready() == (200, "ready")
    await connection.execute("SELECT pgmq.drop_queue('jobs_dlq')")
    await connection.close()
    assert await ready() == (503, "queues-missing")
