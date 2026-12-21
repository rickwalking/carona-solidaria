"""In-process request limits. They assume one API process (plan section 6)."""

import ipaddress
import time
from collections import deque
from collections.abc import Callable, Mapping
from http import HTTPStatus
from typing import ClassVar

from fastapi import Request

from app.core.errors import AppError

AUTH_LIMIT = 10
WINDOW_SECONDS = 60


class RateLimitedError(AppError):
    status = HTTPStatus.TOO_MANY_REQUESTS
    code = "rate-limited"
    headers: ClassVar[Mapping[str, str] | None] = {"Retry-After": str(WINDOW_SECONDS)}


class RateLimiter:
    """At most `limit` accepted hits per key in any `window` seconds."""

    def __init__(
        self,
        limit: int = AUTH_LIMIT,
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


async def limit_auth_requests(request: Request) -> None:
    limiter: RateLimiter = request.app.state.auth.limiter
    limiter.check(client_key(request.client.host if request.client else None))
