"""Wires the authentication components from the settings, once per process."""

import logging
import secrets
from collections.abc import Mapping
from dataclasses import dataclass, field

import httpx

from app.core.access_tokens import AccessTokens
from app.core.identity import (
    AppleCredentials,
    AppleIdentityProvider,
    GoogleIdentityProvider,
    IdentityProvider,
    Provider,
)
from app.core.rate_limit import RateLimiter
from app.core.settings import Settings
from app.shared.clock import Clock, SystemClock

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class AuthComponents:
    # Only the providers that have credentials.
    providers: Mapping[Provider, IdentityProvider]
    access_tokens: AccessTokens
    clock: Clock
    limiter: RateLimiter = field(default_factory=RateLimiter)


def build_auth(
    settings: Settings, http: httpx.AsyncClient, clock: Clock | None = None
) -> AuthComponents:
    clock = clock or SystemClock()
    keys = {kid: key.get_secret_value() for kid, key in settings.jwt_signing_keys.items()}
    if not keys:
        # Never in production: `Settings` requires the keys there.
        logger.warning("JWT_SIGNING_KEYS is unset: access tokens will not survive a restart")
        keys = {"ephemeral": secrets.token_urlsafe(32)}
    return AuthComponents(_providers(settings, http, clock), AccessTokens(keys), clock)


def _providers(
    settings: Settings, http: httpx.AsyncClient, clock: Clock
) -> dict[Provider, IdentityProvider]:
    providers: dict[Provider, IdentityProvider] = {}
    if settings.google_web_client_id:
        providers[Provider.GOOGLE] = GoogleIdentityProvider(
            http,
            clock,
            web_client_id=settings.google_web_client_id,
            ios_client_id=settings.google_ios_client_id,
            android_client_ids=settings.google_android_client_ids,
        )
    if (
        settings.apple_bundle_id
        and settings.apple_team_id
        and settings.apple_key_id
        and settings.apple_private_key
    ):
        providers[Provider.APPLE] = AppleIdentityProvider(
            http,
            clock,
            AppleCredentials(
                bundle_id=settings.apple_bundle_id,
                team_id=settings.apple_team_id,
                key_id=settings.apple_key_id,
                # One-line form for environment files: "\n" written out.
                private_key=settings.apple_private_key.get_secret_value().replace("\\n", "\n"),
                token_encryption_keys=tuple(
                    key.get_secret_value() for key in settings.apple_token_encryption_keys
                ),
            ),
        )
    return providers
