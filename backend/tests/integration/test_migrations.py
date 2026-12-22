"""Alembic round trip on a new database: upgrade, check, downgrade -1, upgrade."""

import asyncio
import shutil
from collections.abc import Callable
from pathlib import Path

import asyncpg
from sqlalchemy import MetaData

from alembic import command
from app.core.system.models import WorkerHeartbeat
from app.modules.membership.models import Member
from app.shared.orm import NAMING_CONVENTION
from tests.helpers.database import BACKEND, Database
from tests.integration.test_geo import Place

SNAPSHOT = """
SELECT 'queue ' || queue_name FROM pgmq.meta
UNION ALL SELECT 'relation ' || oid::regclass || ' ' || coalesce(relacl::text, '')
  FROM pg_class WHERE relnamespace IN ('public'::regnamespace, 'pgmq'::regnamespace)
UNION ALL SELECT 'column ' || table_name || '.' || column_name || ' ' || data_type || is_nullable
  FROM information_schema.columns WHERE table_schema = 'public'
UNION ALL SELECT 'schema ' || nspname || ' ' || coalesce(nspacl::text, '')
  FROM pg_namespace WHERE nspname IN ('public', 'pgmq')
UNION ALL SELECT 'type ' || oid::regtype FROM pg_type
  WHERE typnamespace = 'public'::regnamespace AND typtype = 'e'
UNION ALL SELECT 'function ' || oid::regprocedure || ' ' || coalesce(proacl::text, '')
  FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname ~ '^(ride|sync|check)_'
UNION ALL SELECT 'trigger ' || pg_get_triggerdef(oid)
  FROM pg_trigger WHERE NOT tgisinternal
UNION ALL SELECT 'extension ' || extname FROM pg_extension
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
    assert snapshot(empty_database) != upgraded
    command.upgrade(config, "head")
    command.check(config)
    assert snapshot(empty_database) == upgraded

    command.downgrade(config, "base")
    downgraded = snapshot(empty_database)
    assert queues(downgraded) == set()
    assert not any(item.startswith("type ") for item in downgraded)
    assert not any(item.startswith(("function ", "trigger ")) for item in downgraded)
    assert "extension citext" not in downgraded
    assert not any("carona_app" in item for item in downgraded)

    command.upgrade(config, "head")
    command.check(config)
    assert snapshot(empty_database) == upgraded


def test_autogenerate_handles_geo_point_columns(empty_database: Database, tmp_path: Path) -> None:
    """A generated migration for a spatial table runs as written, both ways."""
    config = empty_database.alembic_config()
    scripts = tmp_path / "alembic"
    shutil.copytree(BACKEND / "alembic", scripts, ignore=shutil.ignore_patterns("__pycache__"))
    config.set_main_option("script_location", str(scripts))
    config.attributes["metadata"] = metadata = MetaData(naming_convention=NAMING_CONVENTION)
    for table in {
        *Member.metadata.tables.values(),
        *WorkerHeartbeat.metadata.tables.values(),
        Place.metadata.tables[Place.__tablename__],
    }:
        table.to_metadata(metadata)
    command.upgrade(config, "head")

    command.revision(config, "add places", autogenerate=True)
    (generated,) = scripts.glob("versions/*_add_places.py")
    assert "GeoPointType()" in generated.read_text()

    command.upgrade(config, "head")
    command.check(config)
    command.downgrade(config, "-1")
    command.upgrade(config, "head")
    command.check(config)


def runner(database: Database) -> Callable[[str], list[tuple[object, ...]]]:
    def run(statement: str) -> list[tuple[object, ...]]:
        async def execute() -> list[tuple[object, ...]]:
            connection = await asyncpg.connect(database.dsn("postgres"))
            try:
                return [tuple(row) for row in await connection.fetch(statement)]
            finally:
                await connection.close()

        return asyncio.run(execute())

    return run


def test_existing_members_survive_0005_both_ways(empty_database: Database) -> None:
    """An account waiting for its deletion goes back to its earlier status in a downgrade."""
    run = runner(empty_database)
    config = empty_database.alembic_config()
    command.upgrade(config, "0004")
    run(
        "INSERT INTO users (id, role, status, suspension_reason, created_at, updated_at) VALUES"
        " (gen_random_uuid(), 'member', 'pending', NULL, '2026-01-01', now()),"
        " (gen_random_uuid(), 'member', 'suspended', 'coordinator', '2026-01-01', now())"
    )
    run(
        "INSERT INTO identities (id, user_id, provider, subject, created_at)"
        " SELECT gen_random_uuid(), id, 'apple', id::text, '2026-01-01' FROM users"
    )
    command.upgrade(config, "0005")
    assert run("SELECT DISTINCT pending_since = created_at FROM users") == [(True,)]
    assert run("SELECT DISTINCT signed_in_at = created_at FROM identities") == [(True,)]
    run(
        "UPDATE users SET status_before_deletion = status, status = 'deletion_requested',"
        " deletion_requested_at = now(), purge_due_at = now()"
    )
    run(
        "INSERT INTO users (id, role, status, pending_since, purged_at, created_at, updated_at)"
        " VALUES (gen_random_uuid(), 'member', 'purged', now(), now(), now(), '2026-02-01')"
    )
    command.downgrade(config, "0004")
    assert run("SELECT status::text, suspension_reason::text FROM users ORDER BY 1") == [
        ("pending", None),
        ("purged", None),
        ("suspended", "coordinator"),
    ]
    command.upgrade(config, "head")
    assert run("SELECT purged_at = updated_at FROM users WHERE status = 'purged'") == [(True,)]


def test_existing_rejections_get_a_whole_year_in_0007(empty_database: Database) -> None:
    """When they were rejected is not known, so nobody is erased too early."""
    run, config = runner(empty_database), empty_database.alembic_config()
    command.upgrade(config, "0005")
    run(
        "INSERT INTO users (id, role, status, status_before_deletion, deletion_requested_at,"
        " purge_due_at, created_at, updated_at) VALUES"
        " (gen_random_uuid(), 'member', 'rejected', NULL, NULL, NULL, '2020-01-01', now()),"
        " (gen_random_uuid(), 'member', 'deletion_requested', 'rejected', now(), now(),"
        " '2020-01-01', now()),"
        " (gen_random_uuid(), 'member', 'approved', NULL, NULL, NULL, '2020-01-01', now())"
    )
    dated = (
        "SELECT status::text, now() - rejected_at < interval '1 hour' FROM users ORDER BY status"
    )
    command.upgrade(config, "0007")
    assert sorted(run(dated)) == [
        ("approved", None),
        ("deletion_requested", True),
        ("rejected", True),
    ]
    command.downgrade(config, "0005")
    assert run("SELECT count(*) FROM users WHERE status = 'rejected'") == [(1,)]
    command.upgrade(config, "head")
