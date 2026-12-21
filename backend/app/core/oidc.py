"""Provider ID tokens: JWKS cache and signature, issuer, audience and expiry checks."""

import asyncio
import hashlib
import hmac
import logging
from collections.abc import Collection
from datetime import datetime, timedelta
from http import HTTPStatus
from typing import Any

import httpx
import jwt

from app.core.errors import AppError
from app.shared.clock import Clock

SIGNATURE_ALGORITHM = "RS256"
CLOCK_SKEW = timedelta(seconds=30)
UPSTREAM_TIMEOUT_SECONDS = 5
logger = logging.getLogger(__name__)


class InvalidIdTokenError(AppError):
    status = HTTPStatus.UNAUTHORIZED
    code = "invalid-id-token"


class ProviderUnavailableError(AppError):
    status = HTTPStatus.SERVICE_UNAVAILABLE
    code = "provider-unavailable"


class JwksCache:
    """A provider's public keys, in memory.

    They are refreshed hourly and when a token names an unknown key. While the provider is
    unreachable the last copy serves for up to 24 h.
    """

    REFRESH_AFTER = timedelta(hours=1)
    MAX_AGE = timedelta(hours=24)
    # Bounds the upstream calls that made-up key ids, or an outage, can cause.
    RETRY_AFTER = timedelta(minutes=1)

    def __init__(self, http: httpx.AsyncClient, url: str, clock: Clock) -> None:
        self._http, self._url, self._clock = http, url, clock
        self._keys: dict[str, jwt.PyJWK] = {}
        self._fetched_at: datetime | None = None
        self._attempted_at: datetime | None = None
        self._lock = asyncio.Lock()

    async def key(self, kid: str) -> jwt.PyJWK:
        async with self._lock:
            now = self._clock.now()
            stale = self._fetched_at is None or now - self._fetched_at >= self.REFRESH_AFTER
            may_try = self._attempted_at is None or now - self._attempted_at >= self.RETRY_AFTER
            if (stale or kid not in self._keys) and may_try:
                await self._refresh(now)
            if self._fetched_at is None or now - self._fetched_at >= self.MAX_AGE:
                raise ProviderUnavailableError
            if kid in self._keys:
                return self._keys[kid]
            if self._attempted_at != self._fetched_at:
                # The last refresh failed, so the key may just be new.
                raise ProviderUnavailableError
            raise InvalidIdTokenError

    async def _refresh(self, now: datetime) -> None:
        self._attempted_at = now
        try:
            async with asyncio.timeout(UPSTREAM_TIMEOUT_SECONDS):
                response = await self._http.get(self._url)
            response.raise_for_status()
            keys = _parse_jwks(response.json())
        except (httpx.HTTPError, TimeoutError, ValueError, jwt.PyJWTError) as exc:
            logger.warning(
                "JWKS refresh failed",
                extra={"host": httpx.URL(self._url).host, "error": type(exc).__name__},
            )
            return
        self._keys, self._fetched_at = keys, now


def _parse_jwks(document: Any) -> dict[str, jwt.PyJWK]:
    entries = document.get("keys") if isinstance(document, dict) else None
    if not isinstance(entries, list):
        raise ValueError("not a JWKS document")
    keys = {
        entry["kid"]: jwt.PyJWK.from_dict(entry, algorithm=SIGNATURE_ALGORITHM)
        for entry in entries
        if isinstance(entry, dict) and entry.get("kty") == "RSA" and entry.get("kid")
    }
    if not keys:
        raise ValueError("no usable key")
    return keys


class IdTokenVerifier:
    def __init__(self, jwks: JwksCache, issuers: Collection[str], audiences: Collection[str]):
        self._jwks, self._issuers, self._audiences = jwks, list(issuers), list(audiences)

    async def verify(self, token: str) -> dict[str, Any]:
        """The claims of an ID token that a provider signed for one of our clients."""
        claims = await self.verify_signed(token, ["exp", "iat", "iss", "aud", "sub"])
        if not claims["sub"]:
            raise InvalidIdTokenError
        return claims

    async def verify_signed(self, token: str, required: list[str]) -> dict[str, Any]:
        """The same checks for any token of the provider: `required` claims must be there."""
        try:
            kid = jwt.get_unverified_header(token)["kid"]
            claims = jwt.decode(
                token,
                await self._jwks.key(kid),
                algorithms=[SIGNATURE_ALGORITHM],
                audience=self._audiences,
                issuer=self._issuers,
                leeway=CLOCK_SKEW,
                options={"require": required},
            )
        except (jwt.PyJWTError, KeyError, ValueError, TypeError) as exc:
            raise InvalidIdTokenError from exc
        # A token for several audiences was not issued for us alone.
        if not isinstance(claims["aud"], str):
            raise InvalidIdTokenError
        return claims


def check_nonce(claims: dict[str, Any], nonce: str) -> None:
    """The app sends the raw nonce; the provider got, and signed, its SHA-256 in hex."""
    claim = claims.get("nonce")
    expected = hashlib.sha256(nonce.encode()).hexdigest()
    if not isinstance(claim, str) or not hmac.compare_digest(claim.encode(), expected.encode()):
        raise InvalidIdTokenError
