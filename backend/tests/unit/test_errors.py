import json
import logging
import uuid
from collections.abc import AsyncIterator
from http import HTTPStatus

import pytest
from fastapi import Depends, FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.core.errors import AppError
from app.core.logging import JsonFormatter
from app.core.security import get_bearer_token
from app.main import create_app
from tests.helpers.http import client_for
from tests.helpers.settings import make_settings


class EventClosedError(AppError):
    status = HTTPStatus.CONFLICT
    code = "event-closed"


class Body(BaseModel):
    seats: int


async def closed() -> None:
    raise EventClosedError


async def boom(offer_id: str) -> None:
    raise RuntimeError(f"Maria {offer_id}")


async def create(body: Body) -> None:
    raise AssertionError(body)


async def broken_stream() -> StreamingResponse:
    async def chunks() -> AsyncIterator[bytes]:
        yield b"partial"
        raise RuntimeError("late failure")

    return StreamingResponse(chunks())


async def token(value: str = Depends(get_bearer_token)) -> str:
    return value


@pytest.fixture
def app() -> FastAPI:
    app = create_app(make_settings())
    app.add_api_route("/closed", closed)
    app.add_api_route("/boom/{offer_id}", boom)
    app.add_api_route("/create", create, methods=["POST"])
    app.add_api_route("/stream", broken_stream)
    app.add_api_route("/token", token)
    return app


@pytest.mark.parametrize(
    ("method", "path", "status", "code"),
    [
        ("GET", "/closed", 409, "event-closed"),
        ("GET", "/missing", 404, "not-found"),
        ("DELETE", "/closed", 405, "method-not-allowed"),
        ("GET", "/boom/1", 500, "internal-error"),
        ("GET", "/token", 401, "not-authenticated"),
    ],
)
async def test_errors_are_problem_json(
    app: FastAPI, method: str, path: str, status: int, code: str
) -> None:
    async with client_for(app) as client:
        response = await client.request(method, path)
    assert response.status_code == status
    assert response.headers["content-type"] == "application/problem+json"
    assert response.json() == {
        "type": code,
        "title": HTTPStatus(status).phrase,
        "status": status,
        "request_id": response.headers["x-request-id"],
    }


async def test_error_headers_are_kept(app: FastAPI) -> None:
    async with client_for(app) as client:
        assert (await client.delete("/closed")).headers["allow"] == "GET"
        assert (await client.get("/token")).headers["www-authenticate"] == "Bearer"


async def test_bearer_token_is_extracted(app: FastAPI) -> None:
    async with client_for(app) as client:
        response = await client.get("/token", headers={"Authorization": "Bearer abc"})
    assert response.json() == "abc"


async def test_validation_errors_give_the_place_and_never_the_input(app: FastAPI) -> None:
    async with client_for(app) as client:
        response = await client.post("/create", json={"seats": "+5511912345678 Maria"})
    assert response.status_code == 422
    assert response.json()["type"] == "validation-error"
    assert response.json()["errors"] == [{"location": ["body", "seats"], "code": "int_parsing"}]
    assert "Maria" not in response.text


async def test_failure_after_the_response_started_is_reraised(app: FastAPI) -> None:
    async with client_for(app) as client:
        with pytest.raises(RuntimeError, match="late failure"):
            await client.get("/stream")


async def test_request_id_is_echoed_only_when_it_is_a_uuid(app: FastAPI) -> None:
    sent = str(uuid.uuid4())
    async with client_for(app) as client:
        kept = await client.get("/health", headers={"X-Request-ID": sent})
        replaced = await client.get("/health", headers={"X-Request-ID": "maria@example.com"})
    assert kept.headers["x-request-id"] == sent
    assert uuid.UUID(replaced.headers["x-request-id"]).version == 7


async def test_access_log_has_the_route_template_and_no_query(
    app: FastAPI, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, "app"):
        async with client_for(app) as client:
            response = await client.get("/boom/42?lat=-23.5505&lng=-46.6333")
            await client.get("/api/v1/config")
            await client.get("/maria@example.com")
    lines = [json.loads(JsonFormatter().format(record)) for record in caplog.records]
    access = [line for line in lines if line["message"] == "request"]
    assert [(a["method"], a["route"], a["status"]) for a in access] == [
        ("GET", "/boom/{offer_id}", 500),
        ("GET", "/api/v1/config", 200),
        ("GET", "unmatched", 404),
    ]
    assert response.headers["x-request-id"]
    text = json.dumps(lines)
    assert not any(leak in text for leak in ("23.5505", "maria", "Maria"))
