"""`python -m app.serve` and the worker process, without a database."""

import asyncio
import os
from typing import Any

import pytest
import uvicorn
from fastapi import FastAPI

from app import serve
from app.core.settings import WorkerSettings
from app.worker import process
from app.worker.bounded import WorkerStuckError
from app.worker.registry import Registry
from app.worker.timing import Timing
from tests.helpers.settings import make_settings, make_worker_settings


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
        task = asyncio.create_task(
            process.run(make_settings(), stop, Registry(), Timing(retry=0.01))
        )
        await asyncio.sleep(0.2)
        assert not task.done()
        stop.set()
        await asyncio.wait_for(task, 5)
    messages = [record.message for record in caplog.records]
    assert messages.count("readiness check failed") > 1
    assert "worker ready" not in messages
    assert messages[-1] == "worker stopped"


@pytest.mark.parametrize(("refused", "code"), [(False, 0), (True, 1)])
async def test_worker_main_sets_up_sentry_and_returns_the_exit_code(
    monkeypatch: pytest.MonkeyPatch, refused: bool, code: int
) -> None:
    calls: list[str] = []

    async def run(_settings: WorkerSettings, _stop: asyncio.Event, _registry: Registry) -> None:
        calls.append("run")
        if refused:
            raise process.AnotherWorkerError

    monkeypatch.setattr(process, "WorkerSettings", make_worker_settings)
    monkeypatch.setattr(process, "configure_logging", lambda _level: None)
    monkeypatch.setattr(process, "init_sentry", lambda _settings: calls.append("sentry"))
    monkeypatch.setattr(process, "run", run)
    assert await process.main() == code
    assert calls == ["sentry", "run"]


async def test_stuck_worker_exits_without_waiting(monkeypatch: pytest.MonkeyPatch) -> None:
    codes: list[int] = []

    async def run(_settings: WorkerSettings, _stop: asyncio.Event, _registry: Registry) -> None:
        raise WorkerStuckError

    monkeypatch.setattr(process, "WorkerSettings", make_worker_settings)
    monkeypatch.setattr(process, "configure_logging", lambda _level: None)
    monkeypatch.setattr(process, "run", run)
    monkeypatch.setattr(os, "_exit", codes.append)
    await process.main()
    assert codes == [1]
