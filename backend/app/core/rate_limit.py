"""In-process request limits. They assume one API process (plan section 6)."""

import ipaddress
import time
from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from http import HTTPStatus
from typing import ClassVar

from fastapi import Request

from app.core.errors import AppError

WINDOW_SECONDS = 60
# Sign-in, per client address.
SIGN_IN_LIMIT = 10
# The admin console's sign-in, per client address. Each one takes two requests.
ADMIN_SIGN_IN_LIMIT = 20
# Renewals, per device. The app renews about every 15 minutes, so only a loop gets here.
DEVICE_RENEWAL_LIMIT = 5
# Renewal, onboarding and sign-out together, per client address: a backstop. A few hundred
# members can share the church's address and open the app in the same minute, so this
# leaves each of 300 members two requests.
CLIENT_SESSION_LIMIT = 600
# Mutations, per member and over all of their devices.
MEMBER_MUTATION_LIMIT = 60


class RateLimitedError(AppError):
    status = HTTPStatus.TOO_MANY_REQUESTS
    code = "rate-limited"
    headers: ClassVar[Mapping[str, str] | None] = {"Retry-After": str(WINDOW_SECONDS)}


class RateLimiter:
    """At most `limit` accepted hits per key in any `window` seconds."""

    def __init__(
        self,
        limit: int,
        window: float = WINDOW_SECONDS,
        now: Callable[[], float] = time.monotonic,
    ) -> None:
        self._limit, self._window, self._now = limit, window, now
        self._hits: dict[str, deque[float]] = {}
        self._swept_at = now()

    def check(self, key: str) -> None:
        now = self._now()
        if now - self._swept_at >= self._window:
            # Forget idle clients, so the table cannot grow without bound.
            self._hits = {k: h for k, h in self._hits.items() if now - h[-1] < self._window}
            self._swept_at = now
        hits = self._hits.setdefault(key, deque())
        while hits and now - hits[0] >= self._window:
            hits.popleft()
        if len(hits) >= self._limit:
            raise RateLimitedError
        hits.append(now)


def client_key(host: str | None) -> str:
    """The client's IPv4 address, or its IPv6 /64: one subscriber owns the whole block."""
    try:
        address = ipaddress.ip_address(host or "")
    except ValueError:
        return "unknown"
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is None:
            return str(ipaddress.ip_network((address, 64), strict=False))
        address = address.ipv4_mapped
    return str(address)


@dataclass
class AuthLimits:
    """Separate counters, so using one up never blocks another."""

    sign_in: RateLimiter = field(default_factory=lambda: RateLimiter(SIGN_IN_LIMIT))
    session: RateLimiter = field(default_factory=lambda: RateLimiter(CLIENT_SESSION_LIMIT))
    device: RateLimiter = field(default_factory=lambda: RateLimiter(DEVICE_RENEWAL_LIMIT))
    admin_sign_in: RateLimiter = field(default_factory=lambda: RateLimiter(ADMIN_SIGN_IN_LIMIT))
    mutation: RateLimiter = field(default_factory=lambda: RateLimiter(MEMBER_MUTATION_LIMIT))


def _client(request: Request) -> str:
    return client_key(request.client.host if request.client else None)


async def limit_sign_in(request: Request) -> None:
    limits: AuthLimits = request.app.state.auth.limits
    limits.sign_in.check(_client(request))


def limit_admin_sign_in(request: Request) -> None:
    limits: AuthLimits = request.app.state.auth.limits
    limits.admin_sign_in.check(_client(request))


async def limit_session_requests(request: Request) -> None:
    """Runs as a route dependency, before anything touches the database."""
    limits: AuthLimits = request.app.state.auth.limits
    limits.session.check(_client(request))
