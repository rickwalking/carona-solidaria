"""Token revocation and Apple's server-to-server notifications."""

import json
from datetime import timedelta
from typing import Any

import pytest

from app.core.errors import AppError
from app.core.identity import (
    AppleEventType,
    AppleIdentityProvider,
    AppleRevokeError,
    Provider,
    SsoCredentials,
)
from tests.helpers.clock import FakeClock
from tests.helpers.providers import (
    BUNDLE,
    CODE,
    NONCE,
    FakeProviders,
    apple_claims,
    apple_notification,
    make_auth,
    sign,
    unreachable,
)

CLOCK = FakeClock()
NOW = CLOCK.now()


def apple(providers: FakeProviders) -> AppleIdentityProvider:
    provider = make_auth(providers, CLOCK).apple
    assert provider is not None
    return provider


async def stored_token(provider: AppleIdentityProvider) -> str:
    verified = await provider.authenticate(SsoCredentials(sign(apple_claims()), NONCE, CODE))
    assert verified.apple_refresh_token_enc
    return verified.apple_refresh_token_enc


async def test_revoke_sends_the_stored_token() -> None:
    provider = apple(providers := FakeProviders())
    await provider.revoke(await stored_token(provider))
    assert str(providers.requests[-1].url) == "https://appleid.apple.com/auth/revoke"
    form = providers.last_form()
    assert form.pop("client_secret")
    assert form == {
        "client_id": BUNDLE,
        "token": "apple-refresh",
        "token_type_hint": "refresh_token",
    }


async def test_revoke_failures() -> None:
    provider = apple(providers := FakeProviders())
    token = await stored_token(provider)
    with pytest.raises(AppleRevokeError):
        await provider.revoke("encrypted with a lost key")
    providers.revoke_status = 400
    with pytest.raises(AppleRevokeError):
        await provider.revoke(token)
    providers.outage = unreachable
    with pytest.raises(AppleRevokeError):
        await provider.revoke(token)


@pytest.mark.parametrize("kind", list(AppleEventType))
async def test_notifications_are_read(kind: AppleEventType) -> None:
    payload = apple_notification(kind, NOW, email="new@example.com")
    event = await apple(FakeProviders()).read_notification(payload)
    assert event is not None
    assert (event.type, event.subject, event.occurred_at) == (kind, "subject-1", NOW)
    assert event.email == "new@example.com"
    assert "subject-1" not in repr(event)
    assert "new@example.com" not in repr(event)


async def test_events_as_a_string_and_milliseconds() -> None:
    event = {"type": "consent-revoked", "sub": "s", "event_time": int(NOW.timestamp() * 1000)}
    payload = signed(events=json.dumps(event))
    read = await apple(FakeProviders()).read_notification(payload)
    assert read is not None
    assert read.occurred_at == NOW


async def test_unknown_event_types_are_ignored() -> None:
    payload = apple_notification("something-new", NOW)
    assert await apple(FakeProviders()).read_notification(payload) is None


def signed(key: str = "provider-key", **overrides: Any) -> str:
    event = {"type": "account-deleted", "sub": "s", "event_time": int(NOW.timestamp())}
    issuer = "https://appleid.apple.com"
    claims = {"iss": issuer, "aud": BUNDLE, "iat": NOW, "events": event} | overrides
    return sign({k: v for k, v in claims.items() if v is not None}, key=key, kid="provider-key")


@pytest.mark.parametrize(
    "payload",
    [
        "garbage",
        signed(key="someone-else"),
        signed(aud="another.app"),
        signed(aud=[BUNDLE, "another.app"]),
        signed(iss="https://accounts.google.com"),
        signed(iat=None),
        signed(exp=NOW - timedelta(hours=1)),
        signed(events=None),
        signed(events="not json"),
        signed(events=[]),
        signed(events={"type": "account-deleted", "sub": "s"}),
        signed(events={"type": "account-deleted", "event_time": 1}),
        signed(events={"type": "account-deleted", "sub": "", "event_time": 1}),
        signed(events={"type": "account-deleted", "sub": "s", "event_time": "now"}),
        signed(events={"type": "account-deleted", "sub": "s", "event_time": 1e300}),
        # A sign-in token of the same person is not a notification.
        sign(apple_claims()),
    ],
)
async def test_forged_or_malformed_notifications_are_refused(payload: str) -> None:
    with pytest.raises(AppError, match="invalid-apple-notification") as error:
        await apple(FakeProviders()).read_notification(payload)
    assert error.value.status == 401


async def test_a_notification_is_not_a_sign_in_token() -> None:
    auth = make_auth(FakeProviders(), CLOCK)
    credentials = SsoCredentials(apple_notification("consent-revoked", NOW), NONCE, CODE)
    with pytest.raises(AppError, match="invalid-id-token"):
        await auth.providers[Provider.APPLE].authenticate(credentials)
