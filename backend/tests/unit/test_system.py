"""/health, /ready rules and GET /config."""

import asyncio
from collections.abc import Collection
from typing import Any

import httpx
import pytest
from sqlalchemy.exc import OperationalError

from app.core.system import service
from app.main import create_app
from app.shared.queues import Queue
from tests.helpers.http import client_for
from tests.helpers.settings import make_settings

FULL_CONFIG: dict[str, Any] = {
    "church_approval_time_text": "Até 2 dias",
    "store_url_ios": "https://apps.apple.com/app/id1",
    "store_url_android": "https://play.google.com/store/apps/details?id=x",
    "church_devotional": [{"text": "Texto", "reference": "Sl 1", "placement": "empty_state"}],
}


async def get_config(headers: dict[str, str] | None = None, **settings: Any) -> httpx.Response:
    async with client_for(create_app(make_settings(**settings))) as client:
        return await client.get("/api/v1/config", headers=headers)


async def test_health_does_not_need_the_database() -> None:
    async with client_for(create_app(make_settings())) as client:
        response = await client.get("/health")
    assert (response.status_code, response.json()) == (200, {"status": "ok"})


async def test_config_returns_exactly_the_documented_fields() -> None:
    # Equality is the no-PII test: a new field cannot appear without being reviewed here.
    response = await get_config(**FULL_CONFIG)
    assert response.status_code == 200
    assert response.json() == {
        "min_supported_version": {"ios": "1.2.0", "android": "1.3.0"},
        "church_name": "Igreja de Teste",
        "accent_color": "#112233",
        "logo_url": "https://church.test/logo.png",
        "support_contact": "mailto:contato@church.test",
        "approval_time_text": "Até 2 dias",
        "store_urls": {
            "ios": "https://apps.apple.com/app/id1",
            "android": "https://play.google.com/store/apps/details?id=x",
        },
        "devotional": [{"text": "Texto", "reference": "Sl 1", "placement": "empty_state"}],
    }


async def test_config_does_not_expose_server_settings() -> None:
    response = await get_config(sentry_dsn="https://key@sentry.test/1", release="abc1234")
    assert not any(
        leak in response.text for leak in ("postgresql", "db-credential", "sentry", "abc1234")
    )


async def test_config_optional_values_are_null() -> None:
    body = (await get_config()).json()
    assert body["approval_time_text"] is None
    assert body["store_urls"] == {"ios": None, "android": None}
    assert body["devotional"] == []


async def test_config_etag_revalidation() -> None:
    first = await get_config()
    etag = first.headers["etag"]
    assert first.headers["cache-control"] == "public, max-age=300"

    for header in (etag, f"W/{etag}", f'"other", {etag}', "*"):
        cached = await get_config({"If-None-Match": header})
        assert (cached.status_code, cached.content) == (304, b"")
        assert cached.headers["etag"] == etag

    async with client_for(create_app(make_settings())) as client:
        lines = [("If-None-Match", '"other"'), ("If-None-Match", etag)]
        assert (await client.get("/api/v1/config", headers=lines)).status_code == 304

    changed = await get_config({"If-None-Match": etag}, church_name="Outra Igreja")
    assert changed.status_code == 200
    assert changed.headers["etag"] != etag


class FakeCatalog:
    def __init__(self, result: Collection[str] | Exception, delay: float = 0) -> None:
        self.result, self.delay = result, delay

    async def queue_names(self) -> set[str]:
        await asyncio.sleep(self.delay)
        if isinstance(self.result, Exception):
            raise self.result
        return set(self.result)


async def test_ready_when_every_queue_exists() -> None:
    await service.check_ready(FakeCatalog({*Queue, "another"}))


@pytest.mark.parametrize("queue", Queue)
async def test_not_ready_when_a_queue_is_missing(queue: Queue) -> None:
    with pytest.raises(service.QueuesMissingError):
        await service.check_ready(FakeCatalog(set(Queue) - {queue}))


@pytest.mark.parametrize(
    "error", [ConnectionRefusedError(), OperationalError("SELECT 1", None, Exception())]
)
async def test_not_ready_when_the_database_fails(error: Exception) -> None:
    with pytest.raises(service.DatabaseUnavailableError):
        await service.check_ready(FakeCatalog(error))


async def test_not_ready_when_the_database_hangs(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(service, "READY_TIMEOUT_SECONDS", 0.01)
    with pytest.raises(service.DatabaseUnavailableError):
        await service.check_ready(FakeCatalog(set(Queue), delay=5))


class FakeMonitor:
    def __init__(self, age: float | None) -> None:
        self.age = age

    async def worker_heartbeat_age(self) -> float | None:
        return self.age


async def test_worker_is_alive_up_to_two_minutes_after_a_beat() -> None:
    await service.check_worker(FakeMonitor(0))
    await service.check_worker(FakeMonitor(120))
    for age in (120.1, None):
        with pytest.raises(service.WorkerStaleError):
            await service.check_worker(FakeMonitor(age))


async def test_ready_endpoint_reports_an_unreachable_database() -> None:
    async with client_for(create_app(make_settings())) as client:
        response = await client.get("/ready")
    assert response.status_code == 503
    assert response.headers["content-type"] == "application/problem+json"
    assert response.json()["type"] == "database-unavailable"
