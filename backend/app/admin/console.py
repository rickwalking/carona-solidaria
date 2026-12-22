"""Mounts the console at `/admin`."""

from datetime import datetime
from http import HTTPStatus
from pathlib import Path

from fastapi import FastAPI
from sqladmin import Admin
from starlette.exceptions import HTTPException
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Mount
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.admin.routing import FreshAuthRequiredError
from app.admin.session import ConsoleSessions
from app.admin.texts import LANGUAGE, error_text, t
from app.admin.views import VIEWS
from app.core.errors import AppError, problem_response
from app.modules.membership.models import LOCAL_TIME

HEADERS = {
    "Content-Security-Policy": "default-src 'none'; style-src 'self';"
    " img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'self';"
    " frame-ancestors 'none'",
    "Content-Language": LANGUAGE,
    # Not `no-referrer`: browsers then send `Origin: null`, which the CSRF check refuses.
    "Referrer-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
}


class ConsoleGuard:
    """404 for everything until a provider is configured, and the headers of every answer."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                extra = dict(HEADERS)
                if "/statics/" not in scope["path"]:
                    extra["Cache-Control"] = "no-store"
                message["headers"] = [
                    *message.get("headers", []),
                    *((name.lower().encode(), value.encode()) for name, value in extra.items()),
                ]
            await send(message)

        if scope["app"].state.auth.web:
            await self.app(scope, receive, send_with_headers)
        else:
            await problem_response(HTTPStatus.NOT_FOUND, "not-found")(scope, receive, send)


def _local(moment: datetime | None) -> str:
    return moment.astimezone(LOCAL_TIME).strftime("%d/%m/%Y %H:%M") if moment else "—"


class Console(Admin):
    """SQLAdmin without its model pages: there is no route that edits a table directly, not
    even by mistake. Everything is a view of `views.py`."""

    def __init__(self, app: FastAPI) -> None:
        self.sessions = ConsoleSessions()
        super().__init__(
            app,
            base_url="/admin",
            title=t("title"),
            templates_dir=str(Path(__file__).parent / "templates"),
            middlewares=[Middleware(ConsoleGuard)],
            authentication_backend=self.sessions,
        )
        statics = [r for r in self.admin.router.routes if isinstance(r, Mount)]
        self.admin.router.routes = [*statics, *self.sessions.routes()]
        self.admin.exception_handlers = {
            HTTPException: self._on_http_exception,
            AppError: self._on_app_error,
        }
        self.admin.state = app.state
        app.state.console = self
        self.templates.env.globals.update(t=t, local=_local, error_text=error_text)
        for view in VIEWS:
            self.add_base_view(view)

    async def _on_app_error(self, request: Request, exc: Exception) -> Response:
        assert isinstance(exc, AppError)  # noqa: S101 -- narrows the handler signature (CS-006)
        return_to = exc.return_to if isinstance(exc, FreshAuthRequiredError) else None
        return await self._error(request, exc.status, exc.code, return_to, exc.headers)

    async def _on_http_exception(self, request: Request, exc: Exception) -> Response:
        assert isinstance(exc, HTTPException)  # noqa: S101 -- narrows the signature (CS-006)
        code = HTTPStatus(exc.status_code).phrase.lower().replace(" ", "-")
        return await self._error(request, exc.status_code, code, None, exc.headers)

    async def _error(
        self,
        request: Request,
        status: int,
        code: str,
        return_to: str | None,
        headers: object,
    ) -> Response:
        response: Response = await self.templates.TemplateResponse(
            request,
            "console/error.html",
            {
                "code": code,
                "return_to": return_to,
                "providers": list(request.app.state.auth.web),
            },
            status_code=status,
        )
        if isinstance(headers, dict):
            response.headers.update(headers)
        return response


def mount_console(app: FastAPI) -> Console:
    return Console(app)
