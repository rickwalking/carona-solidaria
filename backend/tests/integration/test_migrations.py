"""Alembic round trip on a new database: upgrade, check, downgrade -1, upgrade."""

import asyncio

import asyncpg

from alembic import command
from tests.helpers.database import Database

SNAPSHOT = """
SELECT 'queue ' || queue_name FROM pgmq.meta
UNION ALL SELECT 'relation ' || oid::regclass || ' ' || coalesce(relacl::text, '')
  FROM pg_class WHERE relnamespace IN ('public'::regnamespace, 'pgmq'::regnamespace)
UNION ALL SELECT 'schema ' || nspname || ' ' || coalesce(nspacl::text, '')
  FROM pg_namespace WHERE nspname IN ('public', 'pgmq')
UNION ALL SELECT 'default ' || defaclacl::text FROM pg_default_acl
"""


def snapshot(database: Database) -> set[str]:
    async def fetch() -> set[str]:
        connection = await asyncpg.connect(database.dsn("postgres"))
        try:
            return {row[0] for row in await connection.fetch(SNAPSHOT)}
        finally:
            await connection.close()

    return asyncio.run(fetch())


def queues(state: set[str]) -> set[str]:
    return {item.removeprefix("queue ") for item in state if item.startswith("queue ")}


def test_round_trip(empty_database: Database) -> None:
    config = empty_database.alembic_config()

    command.upgrade(config, "head")
    command.check(config)
    upgraded = snapshot(empty_database)
    assert queues(upgraded) == {"domain_events", "domain_events_dlq", "jobs", "jobs_dlq"}

    command.downgrade(config, "-1")
    downgraded = snapshot(empty_database)
    assert queues(downgraded) == set()
    assert not any("carona_app" in item for item in downgraded)

    command.upgrade(config, "head")
    command.check(config)
    assert snapshot(empty_database) == upgraded
