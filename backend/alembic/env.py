"""Alembic environment: runs online, as the owner role, over asyncpg."""

import asyncio
import importlib
import pkgutil
from typing import Literal

from alembic.autogenerate.api import AutogenContext
from geoalchemy2 import alembic_helpers
from sqlalchemy import Connection, pool
from sqlalchemy.ext.asyncio import create_async_engine

import app.core.system.models
import app.modules
from alembic import context
from app.core.settings import MigrationSettings
from app.shared.geo import GeoPointType
from app.shared.orm import Base


def import_models() -> None:
    """Register every context's tables on `Base.metadata`, so autogenerate sees them."""
    for package in pkgutil.iter_modules(app.modules.__path__, "app.modules."):
        if importlib.util.find_spec(f"{package.name}.models"):
            importlib.import_module(f"{package.name}.models")


def render_item(kind: str, item: object, autogen: AutogenContext) -> str | Literal[False]:
    """Write our column type with its import. False means Alembic's own rendering."""
    if kind == "type" and isinstance(item, GeoPointType):
        autogen.imports.add("from app.shared.geo import GeoPointType")
        return "GeoPointType()"
    return False


def run_migrations(connection: Connection) -> None:
    context.configure(
        connection=connection,
        target_metadata=context.config.attributes.get("metadata", Base.metadata),
        include_object=alembic_helpers.include_object,  # Skips PostGIS's own tables.
        render_item=render_item,
    )
    with context.begin_transaction():
        context.run_migrations()


async def run_online() -> None:
    # Tests pass their own container's URL, and planted metadata, through `Config.attributes`.
    url = context.config.attributes.get("url") or str(MigrationSettings().migration_database_url)
    engine = create_async_engine(url, poolclass=pool.NullPool, hide_parameters=True)
    async with engine.connect() as connection:
        await connection.run_sync(run_migrations)
    await engine.dispose()


if context.is_offline_mode():
    raise SystemExit("offline (--sql) migrations are not supported")
import_models()
asyncio.run(run_online())
