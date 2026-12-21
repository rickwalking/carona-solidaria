"""Worker rules that need no database."""

import logging
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.worker.alerts import REPEAT_SECONDS, Alerts
from app.worker.consumer import describe_error
from app.worker.registry import Registry, UnknownMessageError
from app.worker.subscriptions import build_registry
from app.worker.timing import Timing
from tests.helpers.messages import SomethingHappened


async def handler(session: AsyncSession, event: SomethingHappened) -> None: ...


async def task(session: AsyncSession) -> None: ...


def test_default_timing_follows_the_plan() -> None:
    timing = Timing()
    assert [timing.backoff_after(reads) for reads in range(1, 6)] == [30, 120, 600, 1800, 1800]
    assert (timing.visibility, timing.visibility_heartbeat, timing.handler_timeout) == (60, 30, 300)
    assert (timing.worker_heartbeat, timing.maintenance) == (30, 300)


def test_the_application_registry_builds() -> None:
    tasks = {task.name: task.interval for task in build_registry().tasks}
    assert tasks == {"purge-idempotency-keys": timedelta(hours=1)}


@pytest.mark.parametrize(
    "body", [None, "x", [], {}, {"type": None}, {"type": []}, {"type": "Unknown", "data": {}}]
)
def test_unknown_messages(body: Any) -> None:
    registry = Registry()
    registry.subscribe(SomethingHappened, handler)
    with pytest.raises(UnknownMessageError):
        registry.resolve(body)


def test_names_must_be_unique() -> None:
    registry = Registry()
    registry.subscribe(SomethingHappened, handler)
    twin = type("SomethingHappened", (SomethingHappened,), {})
    with pytest.raises(ValueError, match="two message types"):
        registry.subscribe(twin, handler)
    registry.every(timedelta(minutes=1), "task", task)
    with pytest.raises(ValueError, match="two periodic tasks"):
        registry.every(timedelta(minutes=2), "task", task)


def test_error_description_leaves_the_message_out() -> None:
    try:
        raise ValueError("+5511912345678")
    except ValueError as exc:
        description = describe_error(exc)
    assert description.startswith("builtins.ValueError at test_worker_parts.py:")
    assert "912345678" not in description
    assert describe_error(ValueError()) == "builtins.ValueError"


def test_alerts_repeat_hourly_and_restart_when_cleared(caplog: pytest.LogCaptureFixture) -> None:
    now = 0.0
    alerts = Alerts(now=lambda: now)

    def level() -> int:
        alerts.report("key", "message")
        return caplog.records[-1].levelno

    assert [level(), level()] == [logging.ERROR, logging.WARNING]
    now = REPEAT_SECONDS
    assert [level(), level()] == [logging.ERROR, logging.WARNING]
    alerts.clear("key")
    assert level() == logging.ERROR
