"""What really leaves the process: events are captured at the Sentry transport."""

import json
import logging
import uuid

import pytest
import sentry_sdk
from fastapi import FastAPI

from app.core import sentry
from app.main import create_app
from tests.helpers.http import client_for
from tests.helpers.sentry import CapturingTransport
from tests.helpers.settings import make_settings

CANARIES = ("912345678", "maria@example.com", "23.5505", "46.6333", "top-secret", "Maria")


def _failing_app() -> FastAPI:
    app = create_app(make_settings())

    async def boom(offer_id: str) -> None:
        phone = "+5511912345678"
        raise RuntimeError(f"call {phone} or maria@example.com at -23.5505,-46.6333")

    app.add_api_route("/boom/{offer_id}", boom, methods=["POST"])
    return app


def test_default_pii_is_off(transport: CapturingTransport) -> None:
    options = sentry_sdk.get_client().options
    assert options["send_default_pii"] is False
    assert options["include_local_variables"] is False
    assert options["max_request_body_size"] == "never"


async def test_request_failure_reaches_sentry_once_without_personal_data(
    transport: CapturingTransport,
) -> None:
    async with client_for(_failing_app()) as client:
        response = await client.post(
            "/boom/42?lat=-23.5505&lng=-46.6333",
            json={"name": "Maria", "phone": "+5511912345678"},
            headers={"Authorization": "Bearer top-secret", "Cookie": "session=top-secret"},
        )
    assert response.status_code == 500
    (event,) = transport.events
    payload = json.dumps(event)
    assert [canary for canary in CANARIES if canary in payload] == []
    assert event["request"] == {"method": "POST"}
    assert event["transaction"] == "/boom/{offer_id}"
    assert event["exception"]["values"][-1]["type"] == "RuntimeError"


def test_exception_messages_are_dropped(transport: CapturingTransport) -> None:
    canary = str(uuid.uuid7())  # The scrubber keeps UUIDs, so it cannot be what removes it.
    try:
        raise ValueError(canary)
    except ValueError:
        logging.getLogger("test").exception("task failed")
    (event,) = transport.events
    (error,) = event["exception"]["values"]
    assert (error["type"], error["value"]) == ("ValueError", "")
    assert error["stacktrace"]["frames"]
    assert canary not in json.dumps(event)


def test_context_set_by_code_is_scrubbed(transport: CapturingTransport) -> None:
    with sentry_sdk.new_scope() as scope:
        scope.set_user({"id": "0193", "email": "maria@example.com", "ip_address": "10.0.0.1"})
        scope.set_extra("pickup_point", [-23.5505, -46.6333])
        scope.set_tag("driver_phone", "+5511912345678")
        sentry_sdk.capture_message("token=top-secret")
    (event,) = transport.events
    assert event["user"] == {"id": "0193"}
    assert [canary for canary in CANARIES if canary in json.dumps(event)] == []


def test_no_dsn_means_no_sentry(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[object] = []
    monkeypatch.setattr(sentry_sdk, "init", lambda **options: calls.append(options))
    sentry.init_sentry(make_settings())
    assert calls == []
