import asyncio

import pytest

from app import worker
from tests.helpers.database import Database
from tests.helpers.settings import make_settings


async def test_worker_gets_ready_and_stops_cleanly(
    database: Database, caplog: pytest.LogCaptureFixture
) -> None:
    stop = asyncio.Event()
    settings = make_settings(database_url=database.url("carona_app"))
    with caplog.at_level("INFO"):
        task = asyncio.create_task(worker.run(settings, stop))
        for _ in range(500):
            if "worker ready" in caplog.messages:
                break
            await asyncio.sleep(0.01)
        assert "worker ready" in caplog.messages
        assert not task.done()
        stop.set()
        await asyncio.wait_for(task, 5)
    assert caplog.messages[-1] == "worker stopped"
