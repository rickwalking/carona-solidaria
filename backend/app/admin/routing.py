"""What a page and an action of the console are.

Both need a live session. An action also needs its CSRF token, counts against the member's
limit of mutations, and may need a fresh sign-in. Whoever sends a form decides when its last
byte arrives, so the session is checked again after that, and for an action once more under
the member's lock, just before the commit. It returns the `Change` to audit: the
action and its audit entry are committed together, or neither is.
"""

import functools
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from http import HTTPStatus
from typing import Any

from sqladmin import BaseView, expose
from starlette.requests import Request
from starlette.responses import Response

from app.admin.session import SESSION_COOKIE, actor, read_form, redirect, to_login
from app.core.db import session_scope
from app.core.errors import AppError
from app.core.system.audit import AuditAction, Change, record
from app.modules.caronas.service import CaronasModeration
from app.modules.events.deps import get_events_service
from app.modules.events.service import EventsService
from app.modules.membership.deps import get_console_service, get_membership_service
from app.modules.membership.models import NotAnAdminError
from app.modules.membership.service import (
    ConsoleService,
    MembershipService,
    Operator,
    SafetyService,
)
from app.worker.dead_letters import DeadLetterService


class FreshAuthRequiredError(AppError):
    """A high-impact action needs a sign-in of the last 5 minutes."""

    status = HTTPStatus.FORBIDDEN
    code = "fresh-auth-required"

    def __init__(self, return_to: str) -> None:
        super().__init__()
        self.return_to = return_to


class _AbandonedError(Exception):
    """Leaves the transaction without keeping anything, not even what a service committed."""

    def __init__(self, response: Response) -> None:
        super().__init__()
        self.response = response


@dataclass(frozen=True, slots=True)
class Context:
    """One request of a signed-in coordinator, with the services on its session."""

    request: Request
    operator: Operator
    membership: MembershipService
    console: ConsoleService
    events: EventsService
    dead_letters: DeadLetterService
    safety: SafetyService
    moderation: CaronasModeration
    session: Any  # Only to hand it on: the console runs no queries of its own.

    async def render(
        self, template: str, http_status: int = HTTPStatus.OK, **values: Any
    ) -> Response:
        done = self.request.query_params.get("done")
        response: Response = await self.request.app.state.console.templates.TemplateResponse(
            self.request,
            f"console/{template}.html",
            {
                "operator": self.operator,
                "csrf": self.request.state.csrf,
                "done": done if done in AuditAction else None,
                **values,
            },
            status_code=http_status,
        )
        return response


@dataclass(frozen=True, slots=True)
class Rule:
    """What the structural test reads on every route of the console."""

    methods: tuple[str, ...]
    is_action: bool = False
    admin_only: bool = False
    fresh: bool = False


type Page[V] = Callable[[V, Context], Awaitable[Response]]
type Action[V] = Callable[[V, Context], Awaitable[Change | Response]]
type Endpoint[V] = Callable[[V, Request], Awaitable[Response]]


async def _context(request: Request, session: Any) -> Context:
    membership = await get_membership_service(request, session)
    return Context(
        request,
        request.state.operator,
        membership,
        get_console_service(request, session),
        await get_events_service(request, session, membership),
        DeadLetterService(session),
        SafetyService.on(session, request.app.state.auth.clock),
        CaronasModeration.on(session, request.app.state.auth.clock),
        session,
    )


async def _operator(request: Request, session: Any, *, lock: bool = False) -> Operator | None:
    """The caller as they are now, and not when the request began."""
    operator = await get_console_service(request, session).authenticate(
        request.cookies[SESSION_COOKIE], lock=lock
    )
    request.state.operator = operator
    return operator


def _check(operator: Operator, return_to: str, *, admin_only: bool, fresh: bool) -> None:
    if admin_only and not operator.is_admin:
        raise NotAnAdminError
    if fresh and not operator.is_fresh:
        raise FreshAuthRequiredError(return_to)


def _expose[V](path: str, rule: Rule, endpoint: Endpoint[V], name: str) -> Endpoint[V]:
    exposed: Endpoint[V] = expose(path, methods=list(rule.methods), identity=name)(endpoint)
    exposed.rule = rule  # type: ignore[attr-defined]  # read by the structural test (CS-006)
    return exposed


def _name(func: Callable[..., Any]) -> str:
    return func.__qualname__.replace(".", "-").lower()


def page[V: BaseView](
    path: str, *, admin_only: bool = False, fresh: bool = False, method: str = "GET"
) -> Callable[[Page[V]], Endpoint[V]]:
    """Shows something and changes no data. POST is for signing out, and for a search: what is
    typed there can be personal data, which must stay out of URLs."""

    def decorate(func: Page[V]) -> Endpoint[V]:
        @functools.wraps(func)
        async def endpoint(view: V, request: Request) -> Response:
            if method != "GET":
                await read_form(request)
            async with session_scope(request) as session:
                operator = await _operator(request, session)
                if operator is None:
                    return to_login()
                _check(operator, request.url.path, admin_only=admin_only, fresh=fresh)
                return await func(view, await _context(request, session))

        rule = Rule((method,), admin_only=admin_only, fresh=fresh)
        return _expose(path, rule, endpoint, _name(func))

    return decorate


def action[V: BaseView](
    path: str, *, back: str, fresh: bool = False, admin_only: bool = False
) -> Callable[[Action[V]], Endpoint[V]]:
    """Changes something, through a domain service. `back` is the page to return to. If the
    function answers with a page instead of a `Change`, nothing is kept."""

    def decorate(func: Action[V]) -> Endpoint[V]:
        @functools.wraps(func)
        async def endpoint(view: V, request: Request) -> Response:
            state = request.app.state
            return_to = back.format(**request.path_params)
            await read_form(request)
            state.auth.limits.mutation.check(str(request.state.operator.id))
            try:
                async with session_scope(request, atomic=True) as session:
                    operator = await _operator(request, session)
                    if operator is None:
                        raise _AbandonedError(to_login())
                    _check(operator, return_to, admin_only=admin_only, fresh=fresh)
                    result = await func(view, await _context(request, session))
                    if isinstance(result, Response):
                        raise _AbandonedError(result)
                    # After the service, which takes its locks in its own order. A revocation
                    # either is visible now, or waits until this action is committed.
                    operator = await _operator(request, session, lock=True)
                    if operator is None:
                        raise _AbandonedError(to_login())
                    _check(operator, return_to, admin_only=admin_only, fresh=fresh)
                    now = state.auth.clock.now()
                    await record(session, actor(request, operator), result, now)
            except _AbandonedError as abandoned:
                return abandoned.response
            return redirect(f"{return_to}?done={result.action}")

        rule = Rule(("POST",), is_action=True, admin_only=admin_only, fresh=fresh)
        return _expose(path, rule, endpoint, _name(func))

    return decorate
