"""Google and Apple sign-in: from what the app sends to a verified identity (ADR 0004)."""

import asyncio
import json
import logging
from collections.abc import Collection
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from http import HTTPStatus
from typing import Any, Protocol

import httpx
import jwt
from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from app.core.errors import AppError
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

GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_ISSUERS = ("https://accounts.google.com", "accounts.google.com")
# Android tokens carry no nonce (plan decision R3), so only a fresh one is accepted.
GOOGLE_ANDROID_MAX_AGE = timedelta(minutes=5)

APPLE_ISSUER = "https://appleid.apple.com"
APPLE_JWKS_URL = f"{APPLE_ISSUER}/auth/keys"
APPLE_TOKEN_URL = f"{APPLE_ISSUER}/auth/token"
APPLE_REVOKE_URL = f"{APPLE_ISSUER}/auth/revoke"
APPLE_CLIENT_SECRET_TTL = timedelta(minutes=5)

logger = logging.getLogger(__name__)


class Provider(StrEnum):
    GOOGLE = "google"
    APPLE = "apple"


class InvalidAuthorizationCodeError(AppError):
    status = HTTPStatus.UNAUTHORIZED
    code = "invalid-authorization-code"


@dataclass(frozen=True, slots=True)
class SsoCredentials:
    """What the app got from the provider. Never logged."""

    id_token: str = field(repr=False)
    nonce: str | None = field(default=None, repr=False)
    authorization_code: str | None = field(default=None, repr=False)


@dataclass(frozen=True, slots=True)
class VerifiedIdentity:
    provider: Provider
    subject: str = field(repr=False)
    # Only when the provider says that it verified it.
    email: str | None = field(default=None, repr=False)
    apple_refresh_token_enc: str | None = field(default=None, repr=False)


class AppleEventType(StrEnum):
    EMAIL_ENABLED = "email-enabled"
    EMAIL_DISABLED = "email-disabled"
    CONSENT_REVOKED = "consent-revoked"
    ACCOUNT_DELETED = "account-deleted"


class InvalidAppleNotificationError(AppError):
    status = HTTPStatus.UNAUTHORIZED
    code = "invalid-apple-notification"


class AppleRevokeError(Exception):
    """Apple did not confirm that the token is revoked. Worth another try."""


@dataclass(frozen=True, slots=True)
class AppleEvent:
    """What happened to someone's Apple Account, signed by Apple."""

    type: AppleEventType
    subject: str = field(repr=False)
    occurred_at: datetime
    email: str | None = field(default=None, repr=False)


class IdentityProvider(Protocol):
    async def authenticate(self, credentials: SsoCredentials) -> VerifiedIdentity: ...


def _verified_email(claims: dict[str, Any]) -> str | None:
    email = claims.get("email")
    # Apple sends the flag as a boolean or as a string.
    return (
        email if isinstance(email, str) and claims.get("email_verified") in (True, "true") else None
    )


def _from_epoch(value: float) -> datetime:
    """Seconds in Apple's documentation, milliseconds in some of its notifications."""
    return datetime.fromtimestamp(value / 1000 if value > 1e11 else value, UTC)


class GoogleIdentityProvider:
    def __init__(
        self,
        http: httpx.AsyncClient,
        clock: Clock,
        *,
        web_client_id: str,
        ios_client_id: str | None,
        android_client_ids: Collection[str],
    ) -> None:
        self._clock = clock
        self._ios, self._android = ios_client_id, frozenset(android_client_ids)
        audiences = {web_client_id, *android_client_ids}
        if ios_client_id:
            audiences.add(ios_client_id)
        self._verifier = IdTokenVerifier(
            JwksCache(http, GOOGLE_JWKS_URL, clock),
            GOOGLE_ISSUERS,
            audiences,
        )

    async def authenticate(self, credentials: SsoCredentials) -> VerifiedIdentity:
        claims = await self._verifier.verify(credentials.id_token)
        # `azp` is the app that asked for the token; `aud` is then our web client. Google
        # signs both, so the caller cannot choose which platform's rules apply.
        platform_client = claims.get("azp", claims["aud"])
        if platform_client == self._ios:
            if credentials.nonce is None:
                raise InvalidIdTokenError
        elif platform_client in self._android:
            issued_at = datetime.fromtimestamp(claims["iat"], UTC)
            if self._clock.now() - issued_at > GOOGLE_ANDROID_MAX_AGE:
                raise InvalidIdTokenError
        else:
            raise InvalidIdTokenError
        if credentials.nonce is not None or "nonce" in claims:
            check_nonce(claims, credentials.nonce or "")
        return VerifiedIdentity(Provider.GOOGLE, claims["sub"], _verified_email(claims))


@dataclass(frozen=True, slots=True)
class AppleCredentials:
    bundle_id: str
    team_id: str
    key_id: str
    private_key: str = field(repr=False)
    token_encryption_keys: tuple[str, ...] = field(repr=False)


def apple_client_secret(credentials: AppleCredentials, client_id: str, now: datetime) -> str:
    """`client_id` is the app's bundle id, or the Services ID of a website."""
    return jwt.encode(
        {
            "iss": credentials.team_id,
            "sub": client_id,
            "aud": APPLE_ISSUER,
            "iat": now - CLOCK_SKEW,
            "exp": now + APPLE_CLIENT_SECRET_TTL,
        },
        credentials.private_key,
        algorithm="ES256",
        headers={"kid": credentials.key_id},
    )


class AppleIdentityProvider:
    def __init__(self, http: httpx.AsyncClient, clock: Clock, credentials: AppleCredentials):
        self._http, self._clock, self._credentials = http, clock, credentials
        self._cipher = MultiFernet([Fernet(key) for key in credentials.token_encryption_keys])
        self._client_secret()  # A malformed private key must fail at startup.
        self._verifier = IdTokenVerifier(
            JwksCache(http, APPLE_JWKS_URL, clock), [APPLE_ISSUER], [credentials.bundle_id]
        )

    async def authenticate(self, credentials: SsoCredentials) -> VerifiedIdentity:
        if credentials.nonce is None or credentials.authorization_code is None:
            raise InvalidIdTokenError
        claims = await self._verifier.verify(credentials.id_token)
        check_nonce(claims, credentials.nonce)
        refresh_token = await self._exchange(credentials.authorization_code, claims["sub"])
        return VerifiedIdentity(
            Provider.APPLE,
            claims["sub"],
            _verified_email(claims),
            self._cipher.encrypt(refresh_token.encode()).decode(),
        )

    async def _exchange(self, code: str, subject: str) -> str:
        """Trade the one-time code for the refresh token that account deletion revokes."""
        form = {
            "client_id": self._credentials.bundle_id,
            "client_secret": self._client_secret(),
            "code": code,
            "grant_type": "authorization_code",
        }
        try:
            async with asyncio.timeout(UPSTREAM_TIMEOUT_SECONDS):
                response = await self._http.post(APPLE_TOKEN_URL, data=form)
            body = response.json()
            if response.status_code == HTTPStatus.BAD_REQUEST and body["error"] == "invalid_grant":
                raise InvalidAuthorizationCodeError
            response.raise_for_status()
            refresh_token, id_token = body["refresh_token"], body["id_token"]
            if not (isinstance(refresh_token, str) and refresh_token and isinstance(id_token, str)):
                raise ValueError("malformed token response")
        except (httpx.HTTPError, TimeoutError, ValueError, KeyError, TypeError) as exc:
            # Includes `invalid_client`: our credentials are wrong, not the member's.
            logger.warning("Apple code exchange failed", extra={"error": type(exc).__name__})
            raise ProviderUnavailableError from exc
        # The code must belong to the same person as the ID token.
        if (await self._verifier.verify(id_token))["sub"] != subject:
            raise InvalidAuthorizationCodeError
        return refresh_token

    async def revoke(self, refresh_token_enc: str) -> None:
        """End the member's Apple authorization. Apple also confirms a token that was already
        invalid, so repeating this is safe."""
        try:
            token = self._cipher.decrypt(refresh_token_enc).decode()
            async with asyncio.timeout(UPSTREAM_TIMEOUT_SECONDS):
                response = await self._http.post(
                    APPLE_REVOKE_URL,
                    data={
                        "client_id": self._credentials.bundle_id,
                        "client_secret": self._client_secret(),
                        "token": token,
                        "token_type_hint": "refresh_token",
                    },
                )
        except (httpx.HTTPError, TimeoutError, InvalidToken) as exc:
            raise AppleRevokeError from exc
        if response.status_code != HTTPStatus.OK:
            raise AppleRevokeError

    async def read_notification(self, payload: str) -> AppleEvent | None:
        """Verify a server-to-server notification. None for an event type we do not know."""
        try:
            # Apple sends no `exp`; the service ignores events older than the last sign-in.
            claims = await self._verifier.verify_signed(payload, ["iat", "iss", "aud", "events"])
        except InvalidIdTokenError as exc:
            raise InvalidAppleNotificationError from exc
        try:
            events = claims["events"]
            # An object in Apple's documentation, but it has also been sent as a string.
            event = json.loads(events) if isinstance(events, str) else events
            kind, subject, email = event["type"], event["sub"], event.get("email")
            if not (isinstance(kind, str) and isinstance(subject, str) and subject):
                raise ValueError("malformed event")
            occurred_at = _from_epoch(event["event_time"])
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError, OSError) as exc:
            raise InvalidAppleNotificationError from exc
        if kind not in AppleEventType:
            logger.warning("unknown Apple notification type")
            return None
        return AppleEvent(
            AppleEventType(kind), subject, occurred_at, email if isinstance(email, str) else None
        )

    def _client_secret(self) -> str:
        return apple_client_secret(
            self._credentials, self._credentials.bundle_id, self._clock.now()
        )
