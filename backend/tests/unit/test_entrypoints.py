"""`python -m app.serve` and the worker process, without a database."""

import asyncio
from typing import Any

import pytest
import uvicorn
from fastapi import FastAPI

from app import serve, worker
from tests.helpers.settings import make_settings


def test_serve_runs_the_app_without_uvicorn_logging(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[FastAPI, dict[str, Any]]] = []
    monkeypatch.setattr(uvicorn, "run", lambda app, **options: calls.append((app, options)))
    monkeypatch.setattr(serve, "Settings", make_settings)
    monkeypatch.setattr(serve, "configure_logging", lambda _level: None)
    serve.main()
    ((app, options),) = calls
    assert isinstance(app, FastAPI)
    assert options["access_log"] is False
    assert options["log_config"] is None


async def test_worker_retries_until_stopped(caplog: pytest.LogCaptureFixture) -> None:
    stop = asyncio.Event()
    with caplog.at_level("INFO"):
        task = asyncio.create_task(worker.run(make_settings(), stop, retry_seconds=0.01))
        await asyncio.sleep(0.2)
        assert not task.done()
        stop.set()
        await asyncio.wait_for(task, 5)
    messages = [record.message for record in caplog.records]
    assert messages.count("readiness check failed") > 1
    assert "worker ready" not in messages
    assert messages[-1] == "worker stopped"
