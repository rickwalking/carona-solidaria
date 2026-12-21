"""The app role has data access only, never DDL (foundation for the ADR 0011 grants)."""

import asyncpg
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from tests.helpers.database import Database

INSUFFICIENT_PRIVILEGE = "42501"

DDL = [
    "CREATE TABLE public.planted (id int)",
    "CREATE TEMPORARY TABLE planted (id int)",
    "CREATE VIEW public.planted AS SELECT 1",
    "CREATE FUNCTION public.planted() RETURNS int LANGUAGE sql AS 'SELECT 1'",
    "CREATE TYPE public.planted AS ENUM ('a')",
    "CREATE SEQUENCE public.planted",
    "CREATE SCHEMA planted",
    "CREATE EXTENSION hstore",
    "CREATE ROLE planted",
    "CREATE TABLE pgmq.planted (id int)",
    "CREATE INDEX planted ON pgmq.q_jobs (read_ct)",
    "ALTER TABLE pgmq.q_jobs ADD COLUMN planted int",
    "ALTER TABLE public.alembic_version ADD COLUMN planted int",
    "TRUNCATE pgmq.q_jobs",
    "DROP TABLE pgmq.q_jobs",
    "SELECT pgmq.create('planted')",
    "SET ROLE carona_owner",
    "SELECT lo_create(0)",
    "UPDATE public.alembic_version SET version_num = 'x'",
]


async def sqlstate(executor: AsyncSession | AsyncConnection, statement: str) -> str | None:
    with pytest.raises(DBAPIError) as error:
        await executor.execute(text(statement))
    return getattr(error.value.orig, "sqlstate", None)


@pytest.mark.parametrize("statement", DDL)
async def test_app_role_cannot_run_ddl(db_session: AsyncSession, statement: str) -> None:
    assert await sqlstate(db_session, statement) == INSUFFICIENT_PRIVILEGE


@pytest.mark.parametrize("name", ["postgres", "template1"])
async def test_app_role_cannot_enter_other_databases(database: Database, name: str) -> None:
    dsn = database.dsn("carona_app").rpartition("/")[0]
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await asyncpg.connect(f"{dsn}/{name}")


async def test_roles_have_no_special_attributes(db_session: AsyncSession) -> None:
    rows = await db_session.execute(
        text(
            "SELECT rolname, rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls "
            "OR rolreplication FROM pg_roles WHERE rolname LIKE 'carona%' ORDER BY rolname"
        )
    )
    assert [tuple(row) for row in rows] == [("carona_app", False), ("carona_owner", False)]


async def test_new_objects_are_closed_until_a_migration_grants_them(
    owner: AsyncConnection,
) -> None:
    await owner.execute(text("CREATE TABLE public.planted (id int)"))
    await owner.execute(
        text("CREATE FUNCTION public.planted_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'")
    )
    table, function = (
        await owner.execute(
            text(
                "SELECT has_table_privilege('carona_app', 'public.planted',"
                " 'SELECT, INSERT, UPDATE, DELETE'),"
                " has_function_privilege('carona_app', 'public.planted_fn()', 'EXECUTE')"
            )
        )
    ).one()
    assert (table, function) == (False, False)


async def test_app_role_can_use_the_queues(db_session: AsyncSession) -> None:
    async def scalar(statement: str, **parameters: object) -> object:
        return (await db_session.execute(text(statement), parameters)).scalar()

    first = await scalar("SELECT pgmq.send('jobs', '{}')")
    second = await scalar("SELECT pgmq.send('jobs', '{}')")
    read = await db_session.execute(text("SELECT msg_id FROM pgmq.read('jobs', 60, 10)"))
    assert set(read.scalars()) == {first, second}
    set_vt = "SELECT msg_id FROM pgmq.set_vt('jobs', CAST(:id AS bigint), 30)"
    assert await scalar(set_vt, id=first) == first
    assert await scalar("SELECT pgmq.delete('jobs', CAST(:id AS bigint))", id=first) is True
    assert await scalar("SELECT pgmq.archive('jobs', CAST(:id AS bigint))", id=second) is True
    assert await scalar("SELECT queue_length FROM pgmq.metrics('jobs')") == 0
