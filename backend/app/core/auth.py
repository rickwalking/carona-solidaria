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
from app.core.rate_limit import AuthLimits
from app.core.settings import AppleSettings, Settings
from app.shared.clock import Clock, SystemClock

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class AuthComponents:
    # Only the providers that have credentials.
    providers: Mapping[Provider, IdentityProvider]
    access_tokens: AccessTokens
    clock: Clock
    limits: AuthLimits = field(default_factory=AuthLimits)
    # Also in `providers`. Here for its server-to-server notifications.
    apple: AppleIdentityProvider | None = None


def build_auth(
    settings: Settings, http: httpx.AsyncClient, clock: Clock | None = None
) -> AuthComponents:
    clock = clock or SystemClock()
    keys = {kid: key.get_secret_value() for kid, key in settings.jwt_signing_keys.items()}
    if not keys:
        # Never in production: `Settings` requires the keys there.
        logger.warning("JWT_SIGNING_KEYS is unset: access tokens will not survive a restart")
        keys = {"ephemeral": secrets.token_urlsafe(32)}
    providers: dict[Provider, IdentityProvider] = {}
    if google := _build_google(settings, http, clock):
        providers[Provider.GOOGLE] = google
    if apple := build_apple(settings, http, clock):
        providers[Provider.APPLE] = apple
    return AuthComponents(providers, AccessTokens(keys), clock, apple=apple)


def _build_google(
    settings: Settings, http: httpx.AsyncClient, clock: Clock
) -> GoogleIdentityProvider | None:
    if not settings.google_web_client_id:
        return None
    return GoogleIdentityProvider(
        http,
        clock,
        web_client_id=settings.google_web_client_id,
        ios_client_id=settings.google_ios_client_id,
        android_client_ids=settings.google_android_client_ids,
    )


def build_apple(
    settings: AppleSettings, http: httpx.AsyncClient, clock: Clock
) -> AppleIdentityProvider | None:
    """None without credentials."""
    if not (
        settings.apple_bundle_id
        and settings.apple_team_id
        and settings.apple_key_id
        and settings.apple_private_key
    ):
        return None
    return AppleIdentityProvider(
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
