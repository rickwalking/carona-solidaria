"""The savepoint fixture isolates tests even when the code under test commits."""

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession


@pytest.mark.parametrize("_run", [1, 2])
async def test_committed_data_does_not_survive_the_test(
    db_session: AsyncSession, _run: int
) -> None:
    count = text("SELECT count(*) FROM pgmq.q_domain_events")
    assert await db_session.scalar(count) == 0
    await db_session.execute(text("SELECT pgmq.send('domain_events', '{}')"))
    await db_session.commit()
    assert await db_session.scalar(count) == 1


async def test_engine_hides_bind_values(app_engine: AsyncEngine) -> None:
    async with app_engine.connect() as connection:
        with pytest.raises(Exception, match="hidden") as error:
            await connection.execute(text("SELECT 1 / (:phone - :phone)"), {"phone": 119123})
    assert "119123" not in str(error.value)
