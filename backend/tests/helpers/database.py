"""Containers running our own database image (ADR 0007: no other database, ever)."""

import asyncio
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import asyncpg
from alembic.config import Config
from testcontainers.core.container import DockerContainer
from testcontainers.core.image import DockerImage

BACKEND = Path(__file__).resolve().parents[2]
IMAGE = "carona-solidaria-test-db:latest"
DATABASE = "carona_test"
START_TIMEOUT_SECONDS = 60
# Throwaway credentials of throwaway containers.
CREDENTIALS = {"postgres": "test-admin", "carona_owner": "test-owner", "carona_app": "test-app"}


@dataclass(frozen=True)
class Database:
    host: str
    port: int

    def dsn(self, role: str) -> str:
        return f"postgresql://{role}:{CREDENTIALS[role]}@{self.host}:{self.port}/{DATABASE}"

    def url(self, role: str) -> str:
        return self.dsn(role).replace("postgresql://", "postgresql+asyncpg://")

    def alembic_config(self) -> Config:
        config = Config(BACKEND / "alembic.ini")
        config.attributes["url"] = self.url("carona_owner")
        return config


def build_image() -> None:
    # The layers are cached, so only the first build on a machine takes time.
    DockerImage(path=BACKEND / "docker/db", tag=IMAGE, clean_up=False).build()


async def _wait_until_up(database: Database) -> None:
    # The first-boot init server has no TCP listener, so a TCP login means it is done.
    deadline = time.monotonic() + START_TIMEOUT_SECONDS
    while True:
        try:
            connection = await asyncpg.connect(database.dsn("postgres"), timeout=5)
        except OSError, asyncpg.PostgresError, asyncpg.InterfaceError:
            if time.monotonic() > deadline:
                raise
            await asyncio.sleep(0.1)
        else:
            await connection.close()
            return


@contextmanager
def run_database() -> Iterator[Database]:
    """A new, unmigrated database."""
    container = (
        DockerContainer(IMAGE)
        .with_env("POSTGRES_DB", DATABASE)
        .with_env("POSTGRES_PASSWORD", CREDENTIALS["postgres"])
        .with_env("CARONA_OWNER_PASSWORD", CREDENTIALS["carona_owner"])
        .with_env("CARONA_APP_PASSWORD", CREDENTIALS["carona_app"])
        .with_exposed_ports(5432)
        .with_tmpfs_mount("/var/lib/postgresql")
        .with_command("postgres -c fsync=off")
    )
    with container:
        database = Database(
            container.get_container_host_ip(), int(container.get_exposed_port(5432))
        )
        asyncio.run(_wait_until_up(database))
        yield database
