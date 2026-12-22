"""Who is using the console: its cookies, the CSRF token and the sign-in pages."""

import asyncio
import base64
import hashlib
import hmac
import json
import re
from dataclasses import asdict, dataclass
from http import HTTPStatus
from typing import Any
from urllib.parse import parse_qsl

from sqladmin.authentication import AuthenticationBackend
from starlette.requests import ClientDisconnect, Request
from starlette.responses import RedirectResponse, Response
from starlette.routing import Route

from app.core.db import session_scope
from app.core.errors import AppError
from app.core.identity import Provider
from app.core.rate_limit import limit_admin_sign_in
from app.core.system.audit import Actor, AuditAction, AuditTarget, Change, record
from app.core.web_sign_in import WebAttempt
from app.modules.membership.deps import get_console_service
from app.modules.membership.models import ADMIN_SESSION_TTL
from app.modules.membership.service import Operator

# `__Host-`: https only, for this host only, and no other host can set them.
SESSION_COOKIE = "__Host-carona_admin"
ATTEMPT_COOKIE = "__Host-carona_admin_sign_in"
ATTEMPT_SECONDS = 600
HOME = "/admin/"
FORM_BYTES, FORM_FIELDS, FORM_SECONDS = 64 * 1024, 30, 10
# Where a sign-in may return to: a path of the console, never another site.
_LOCAL_PATH = re.compile(r"/admin(/[A-Za-z0-9_-]+)*/?")


class SignInFailedError(AppError):
    """Cancelled, too old, or started in another browser."""

    status = HTTPStatus.BAD_REQUEST
    code = "sign-in-failed"


class FreshAuthNotConfirmedError(AppError):
    """The provider did not say that the person has just signed in."""

    status = HTTPStatus.FORBIDDEN
    code = "fresh-auth-not-confirmed"


class UnreadableFormError(AppError):
    """Too large, too slow, or not a form of the console."""

    status = HTTPStatus.BAD_REQUEST
    code = "unreadable-form"


class CsrfError(AppError):
    status = HTTPStatus.FORBIDDEN
    code = "csrf"


def csrf_token(session_token: str) -> str:
    """Bound to the session, and useless for finding out its token."""
    return hmac.new(session_token.encode(), b"csrf", hashlib.sha256).hexdigest()


async def _read_form(request: Request) -> dict[str, str]:
    body = b""
    try:
        async with asyncio.timeout(FORM_SECONDS):
            async for chunk in request.stream():
                body += chunk
                if len(body) > FORM_BYTES:
                    raise UnreadableFormError
        fields = parse_qsl(body.decode(), keep_blank_values=True, max_num_fields=FORM_FIELDS)
    except (TimeoutError, ValueError, ClientDisconnect) as exc:
        raise UnreadableFormError from exc
    # PostgreSQL text cannot hold a NUL.
    return {name: value.replace("\0", "") for name, value in fields}


async def read_form(request: Request) -> None:
    """Into `request.state.form`. It must carry the token of this session, and come from our
    own page. The body may arrive long after the session was checked: check it again."""
    origin = request.headers.get("origin")
    base = request.app.state.settings.admin_base_url
    if origin is not None and origin != str(base).removesuffix("/").removesuffix("/admin"):
        raise CsrfError
    form = await _read_form(request)
    if not hmac.compare_digest(form.get("csrf", "").encode(), request.state.csrf.encode()):
        raise CsrfError
    request.state.form = form


def actor(request: Request, operator: Operator) -> Actor:
    return Actor(
        id=operator.id,
        ip=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent"),
    )


def _set_cookie(response: Response, name: str, value: str, seconds: int) -> None:
    # Lax: coordinators arrive through links in the app, and from the provider.
    response.set_cookie(
        name, value, max_age=seconds, path="/", secure=True, httponly=True, samesite="lax"
    )


def _delete_cookie(response: Response, name: str) -> None:
    response.delete_cookie(name, path="/", secure=True, httponly=True, samesite="lax")


def redirect(path: str) -> RedirectResponse:
    return RedirectResponse(path, HTTPStatus.SEE_OTHER)


def to_login() -> Response:
    return redirect("/admin/login")


def signed_out() -> Response:
    response = to_login()
    _delete_cookie(response, SESSION_COOKIE)
    return response


@dataclass(frozen=True, slots=True)
class _Attempt:
    """What the browser keeps while the person is at the provider."""

    provider: str
    state: str
    nonce: str
    verifier: str
    return_to: str
    must_be_fresh: bool

    def encode(self) -> str:
        return base64.urlsafe_b64encode(json.dumps(asdict(self)).encode()).decode()

    @classmethod
    def decode(cls, value: str) -> _Attempt:
        try:
            attempt = cls(**json.loads(base64.urlsafe_b64decode(value)))
        except (ValueError, TypeError) as exc:
            raise SignInFailedError from exc
        if not all(isinstance(v, str) for v in (attempt.provider, attempt.state, attempt.nonce)):
            raise SignInFailedError
        return attempt


def _provider(request: Request) -> Provider:
    name = request.path_params["provider"]
    if name not in request.app.state.auth.web:
        raise SignInFailedError
    return Provider(name)


def _local(path: str | None) -> str:
    return path if path and _LOCAL_PATH.fullmatch(path) else HOME


class ConsoleSessions(AuthenticationBackend):
    """SQLAdmin asks it before every exposed page. The sign-in pages are routes of their own."""

    def __init__(self) -> None:
        # Not `super()`: it would add a session that lives in a signed cookie, which cannot be
        # revoked.
        self.middlewares = []

    async def authenticate(self, request: Request) -> Response | bool:
        token = request.cookies.get(SESSION_COOKIE)
        if token:
            async with session_scope(request) as session:
                operator = await get_console_service(request, session).authenticate(token)
            if operator is not None:
                request.state.operator, request.state.csrf = operator, csrf_token(token)
                return True
        return to_login()

    async def get_user_id(self, request: Request) -> Any:
        return request.state.operator.id

    # --- the only pages without a session -----------------------------------------------

    def routes(self) -> list[Route]:
        return [
            Route("/login", self.show_login, name="login"),
            Route("/login/{provider}", self.start, name="login-start"),
            Route("/login/{provider}/callback", self.finish, name="login-callback"),
        ]

    async def show_login(self, request: Request) -> Response:
        response: Response = await request.app.state.console.templates.TemplateResponse(
            request, "console/login.html", {"providers": list(request.app.state.auth.web)}
        )
        return response

    async def start(self, request: Request) -> Response:
        limit_admin_sign_in(request)
        provider, secrets = _provider(request), WebAttempt.start()
        attempt = _Attempt(
            provider=provider,
            state=secrets.state,
            nonce=secrets.nonce,
            verifier=secrets.verifier,
            return_to=_local(request.query_params.get("return_to")),
            must_be_fresh=request.query_params.get("fresh") == "1",
        )
        response = redirect(request.app.state.auth.web[provider].authorization_url(secrets))
        _set_cookie(response, ATTEMPT_COOKIE, attempt.encode(), ATTEMPT_SECONDS)
        return response

    async def finish(self, request: Request) -> Response:
        """Every sign-in opens a new session and ends the one the browser had, so a
        confirmation of the identity also replaces the token."""
        limit_admin_sign_in(request)
        provider = _provider(request)
        attempt = _Attempt.decode(request.cookies.get(ATTEMPT_COOKIE, ""))
        state, code = request.query_params.get("state", ""), request.query_params.get("code")
        if (
            attempt.provider != provider
            or not hmac.compare_digest(attempt.state.encode(), state.encode())
            or not code
        ):
            raise SignInFailedError
        # Before any query: no database transaction stays open during the provider calls.
        identity = await request.app.state.auth.web[provider].complete(
            code, WebAttempt(attempt.state, attempt.nonce, attempt.verifier)
        )
        async with session_scope(request, atomic=True) as session:
            console = get_console_service(request, session)
            token, operator = await console.open_session(
                provider,
                identity.subject,
                identity.authenticated_at,
                replaces=request.cookies.get(SESSION_COOKIE),
            )
            change = Change(AuditAction.SIGNED_IN, AuditTarget.MEMBER, operator.id)
            now = request.app.state.auth.clock.now()
            await record(session, actor(request, operator), change, now)
        response = redirect(_local(attempt.return_to))
        if attempt.must_be_fresh and not operator.is_fresh:
            response = redirect("/admin/not-confirmed")
        _set_cookie(response, SESSION_COOKIE, token, int(ADMIN_SESSION_TTL.total_seconds()))
        _delete_cookie(response, ATTEMPT_COOKIE)
        return response
