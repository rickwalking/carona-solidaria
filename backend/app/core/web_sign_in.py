"""Sign-in for the admin console: the authorization-code flow in a browser (plan, OPEN-6).

The provider's answer is bound to the browser that asked by `state`, and its ID token to the
request by `nonce`. `auth_time`, signed by the provider, says when the person last proved who
they are. Without it a sign-in works, but it never counts as a fresh one.
"""

import asyncio
import base64
import hashlib
import json
import logging
import secrets
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from http import HTTPStatus
from urllib.parse import urlencode

import httpx

from app.core.identity import (
    APPLE_ISSUER,
    APPLE_JWKS_URL,
    APPLE_TOKEN_URL,
    GOOGLE_ISSUERS,
    GOOGLE_JWKS_URL,
    AppleCredentials,
    InvalidAuthorizationCodeError,
    Provider,
    apple_client_secret,
)
from app.core.oidc import (
    CLOCK_SKEW,
    UPSTREAM_TIMEOUT_SECONDS,
    IdTokenVerifier,
    InvalidIdTokenError,
    JwksCache,
    ProviderUnavailableError,
    check_nonce,
)
from app.shared.clock import Clock

GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"  # noqa: S105 -- a public URL (CS-006)
APPLE_AUTHORIZE_URL = f"{APPLE_ISSUER}/auth/authorize"
# In seconds: the freshness that high-impact actions need.
MAX_AGE = 300
logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class WebAttempt:
    """The secrets of one sign-in. They stay in the browser that started it."""

    state: str = field(repr=False)
    nonce: str = field(repr=False)
    verifier: str = field(repr=False)

    @classmethod
    def start(cls) -> WebAttempt:
        return cls(*(secrets.token_urlsafe(32) for _ in range(3)))


@dataclass(frozen=True, slots=True)
class WebIdentity:
    provider: Provider
    subject: str = field(repr=False)
    # None if the provider did not say.
    authenticated_at: datetime | None


def _sha256(value: str) -> bytes:
    return hashlib.sha256(value.encode()).digest()


class WebSignIn:
    """One provider. `client_secret` is called for every exchange: Apple's expires."""

    def __init__(
        self,
        provider: Provider,
        http: httpx.AsyncClient,
        clock: Clock,
        verifier: IdTokenVerifier,
        *,
        authorize_url: str,
        token_url: str,
        client_id: str,
        client_secret: Callable[[], str],
        redirect_uri: str,
        extra: Mapping[str, str],
    ) -> None:
        self._provider, self._http, self._clock, self._verifier = provider, http, clock, verifier
        self._authorize_url, self._token_url = authorize_url, token_url
        self._client_id, self._client_secret = client_id, client_secret
        self._redirect_uri, self._extra = redirect_uri, extra

    def authorization_url(self, attempt: WebAttempt) -> str:
        challenge = base64.urlsafe_b64encode(_sha256(attempt.verifier)).rstrip(b"=").decode()
        query = {
            "response_type": "code",
            "client_id": self._client_id,
            "redirect_uri": self._redirect_uri,
            "state": attempt.state,
            # Hashed, as in the app: see `check_nonce`.
            "nonce": _sha256(attempt.nonce).hex(),
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "max_age": str(MAX_AGE),
            **self._extra,
        }
        return f"{self._authorize_url}?{urlencode(query)}"

    async def complete(self, code: str, attempt: WebAttempt) -> WebIdentity:
        claims = await self._verifier.verify(await self._exchange(code, attempt.verifier))
        check_nonce(claims, attempt.nonce)
        return WebIdentity(self._provider, claims["sub"], self._auth_time(claims.get("auth_time")))

    def _auth_time(self, value: object) -> datetime | None:
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, int | float):
            raise InvalidIdTokenError
        try:
            authenticated_at = datetime.fromtimestamp(value, UTC)
        except (ValueError, OverflowError, OSError) as exc:
            raise InvalidIdTokenError from exc
        now = self._clock.now()
        if authenticated_at > now + CLOCK_SKEW:
            raise InvalidIdTokenError
        return min(authenticated_at, now)

    async def _exchange(self, code: str, verifier: str) -> str:
        form = {
            "client_id": self._client_id,
            "client_secret": self._client_secret(),
            "code": code,
            "code_verifier": verifier,
            "grant_type": "authorization_code",
            "redirect_uri": self._redirect_uri,
        }
        try:
            async with asyncio.timeout(UPSTREAM_TIMEOUT_SECONDS):
                response = await self._http.post(self._token_url, data=form)
            body = response.json()
            if response.status_code == HTTPStatus.BAD_REQUEST and body["error"] == "invalid_grant":
                raise InvalidAuthorizationCodeError
            response.raise_for_status()
            id_token = body["id_token"]
            if not isinstance(id_token, str):
                raise ValueError("malformed token response")
        except (httpx.HTTPError, TimeoutError, ValueError, KeyError, TypeError) as exc:
            logger.warning(
                "web sign-in exchange failed",
                extra={"provider": self._provider, "error": type(exc).__name__},
            )
            raise ProviderUnavailableError from exc
        # Apple also sends a refresh token. The console has no use for it, so it is dropped.
        return id_token


def google_web_sign_in(
    http: httpx.AsyncClient, clock: Clock, *, client_id: str, client_secret: str, redirect_uri: str
) -> WebSignIn:
    return WebSignIn(
        Provider.GOOGLE,
        http,
        clock,
        IdTokenVerifier(JwksCache(http, GOOGLE_JWKS_URL, clock), GOOGLE_ISSUERS, [client_id]),
        authorize_url=GOOGLE_AUTHORIZE_URL,
        token_url=GOOGLE_TOKEN_URL,
        client_id=client_id,
        client_secret=lambda: client_secret,
        redirect_uri=redirect_uri,
        extra={
            "scope": "openid",
            "prompt": "select_account",
            # Google leaves `auth_time` out unless it is asked for, and unless "Session age
            # claims" is on in the Cloud project.
            "claims": json.dumps({"id_token": {"auth_time": {"essential": True}}}),
        },
    )


def apple_web_sign_in(
    http: httpx.AsyncClient,
    clock: Clock,
    credentials: AppleCredentials,
    *,
    services_id: str,
    redirect_uri: str,
) -> WebSignIn:
    return WebSignIn(
        Provider.APPLE,
        http,
        clock,
        IdTokenVerifier(JwksCache(http, APPLE_JWKS_URL, clock), [APPLE_ISSUER], [services_id]),
        authorize_url=APPLE_AUTHORIZE_URL,
        token_url=APPLE_TOKEN_URL,
        client_id=services_id,
        client_secret=lambda: apple_client_secret(credentials, services_id, clock.now()),
        redirect_uri=redirect_uri,
        # No `scope`: with one, Apple would answer with a cross-site POST, which comes without
        # our cookies. The subject is all that the console needs.
        extra={"response_mode": "query"},
    )
