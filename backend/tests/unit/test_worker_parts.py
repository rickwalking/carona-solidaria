"""Worker rules that need no database."""

import logging
import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.caronas import service as caronas
from app.modules.membership.service import ContinueDeletion
from app.shared.events import DomainEvent
from app.shared.ids import new_id
from app.worker.alerts import REPEAT_SECONDS, Alerts
from app.worker.consumer import describe_error
from app.worker.registry import Registry, UnknownMessageError
from app.worker.subscriptions import build_registry
from app.worker.timing import Timing
from tests.helpers.messages import SomethingHappened
from tests.helpers.settings import make_worker_settings


async def handler(session: AsyncSession, event: SomethingHappened) -> None: ...


async def task(session: AsyncSession) -> None: ...


def test_default_timing_follows_the_plan() -> None:
    timing = Timing()
    assert [timing.backoff_after(reads) for reads in range(1, 6)] == [30, 120, 600, 1800, 1800]
    assert (timing.visibility, timing.visibility_heartbeat, timing.handler_timeout) == (60, 30, 300)
    assert (timing.worker_heartbeat, timing.maintenance) == (30, 300)


async def test_the_application_registry_builds() -> None:
    async with httpx.AsyncClient() as http:
        registry = build_registry(make_worker_settings(), http)
    assert {task.name: task.interval for task in registry.tasks} == {
        "run-deletion-steps": timedelta(minutes=1),
        "purge-accounts": timedelta(hours=1),
        "forget-subject-hashes": timedelta(days=1),
        "delete-expired-sessions": timedelta(hours=1),
        "purge-idempotency-keys": timedelta(hours=1),
        "purge-audit-log": timedelta(days=1),
        "purge-discarded-messages": timedelta(days=1),
        "expire-pending-bookings": timedelta(minutes=1),
        "check-exact-points": timedelta(days=1),
        "expire-exact-points": timedelta(minutes=15),
        "check-commitments": timedelta(days=1),
        "delete-nearby-records": timedelta(days=1),
        "release-waiting-notices": timedelta(minutes=1),
        "remind-of-rides": timedelta(minutes=1),
        "resolve-stale-pushes": timedelta(minutes=1),
        "check-push-receipts": timedelta(minutes=15),
        "warn-expiring-accounts": timedelta(hours=1),
        "report-push-outcomes": timedelta(days=1),
        "delete-old-notices": timedelta(days=1),
        "forget-old-reports": timedelta(days=1),
        "complete-bookings": timedelta(minutes=15),
    }
    # After an outage the checks must see what the expiry cleans up.
    names = [task.name for task in registry.tasks]
    for check in ("check-exact-points", "check-commitments"):
        assert names.index(check) < names.index("expire-exact-points")
    job = ContinueDeletion(member_id=uuid.uuid7())
    message, subscriptions = registry.resolve(job.to_queue())
    assert message == job
    assert len(subscriptions) == 1


async def test_every_event_of_the_contexts_has_a_handler() -> None:
    """One without a handler would be retried, dead-lettered and alerted on."""
    async with httpx.AsyncClient() as http:
        registry = build_registry(make_worker_settings(), http)
    published = [
        event
        for event in DomainEvent.__subclasses__()
        if event.__module__.startswith("app.modules.")
    ]
    assert len(published) > 10
    handled: dict[str, list[object]] = {}
    for event in published:
        fields = {name: str(new_id()) for name in event.model_fields}
        _, handlers = registry.resolve({"type": event.__name__, "data": fields})
        handled[event.__name__] = [handler.handler for handler in handlers]
    assert all(handled.values())
    assert handled["MemberSuspended"] == [caronas.on_member_suspended]
    # A second one could end the rides before their participants are read.
    assert len(handled["EventCancelled"]) == 1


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
