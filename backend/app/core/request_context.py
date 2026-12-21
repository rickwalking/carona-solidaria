"""Request id, access log and last-resort error handling, as one ASGI middleware."""

import logging
import time
import uuid
from http import HTTPStatus

import sentry_sdk
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.errors import problem_response
from app.core.logging import request_id_var
from app.shared.ids import new_id

REQUEST_ID_HEADER = "X-Request-ID"
logger = logging.getLogger(__name__)


def _request_id(scope: Scope) -> str:
    """The caller's id when it is a UUID (never free text in the logs), or a new one."""
    try:
        return str(uuid.UUID(Headers(scope=scope).get(REQUEST_ID_HEADER, "")))
    except ValueError:
        return str(new_id())


def _route_template(scope: Scope) -> str:
    """The matched path template, never the raw path or query string (personal data)."""
    # For included routers, FastAPI keeps the prefixed route here; `scope["route"]` is the
    # original one, without the prefix. An access-log test covers it.
    route = scope.get("fastapi", {}).get("effective_route_context") or scope.get("route")
    return getattr(route, "path_format", None) or "unmatched"


class RequestContextMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_id = _request_id(scope)
        token = request_id_var.set(request_id)
        started = time.perf_counter()
        status: int | None = None

        async def send_with_id(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        except Exception as exc:
            sentry_sdk.capture_exception(exc)
            logger.exception("unhandled exception")
            if status is not None:
                raise  # The response already started; the server must cut the connection.
            response = problem_response(HTTPStatus.INTERNAL_SERVER_ERROR, "internal-error")
            await response(scope, receive, send_with_id)
        finally:
            logger.info(
                "request",
                extra={
                    "method": scope["method"],
                    "route": _route_template(scope),
                    "status": status,
                    "duration_ms": round((time.perf_counter() - started) * 1000, 1),
                },
            )
            request_id_var.reset(token)
