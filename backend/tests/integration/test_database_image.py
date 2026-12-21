from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def test_versions_and_extensions(db_session: AsyncSession) -> None:
    version = await db_session.scalar(text("SHOW server_version_num"))
    assert str(version).startswith("18")
    rows = await db_session.execute(text("SELECT extname, extversion FROM pg_extension"))
    extensions = {row.extname: row.extversion for row in rows}
    assert set(extensions) == {"plpgsql", "postgis", "btree_gist", "pgmq", "citext"}
    assert extensions["pgmq"] == "1.13.2"
