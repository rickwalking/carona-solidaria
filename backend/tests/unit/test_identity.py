"""Google and Apple verification against locally generated keys (ADR 0004, research R3)."""

import json
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import jwt
import pytest
from cryptography.fernet import Fernet, MultiFernet

from app.core.auth import AuthComponents
from app.core.errors import AppError
from app.core.identity import (
    APPLE_TOKEN_URL,
    GOOGLE_JWKS_URL,
    Provider,
    SsoCredentials,
    VerifiedIdentity,
)
from tests.helpers.clock import FakeClock
from tests.helpers.providers import (
    ANDROID,
    BUNDLE,
    CODE,
    IOS,
    NONCE,
    WEB,
    FakeProviders,
    apple_claims,
    apple_key,
    google_claims,
    google_ios_claims,
    hashed,
    make_auth,
    make_auth_settings,
    pem,
    rsa_key,
    sign,
    unreachable,
)


@pytest.fixture
def providers() -> FakeProviders:
    return FakeProviders()


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def auth(providers: FakeProviders, clock: FakeClock) -> AuthComponents:
    return make_auth(providers, clock)


async def google(auth: AuthComponents, token: str, nonce: str | None = None) -> VerifiedIdentity:
    return await auth.providers[Provider.GOOGLE].authenticate(SsoCredentials(token, nonce))


async def apple(
    auth: AuthComponents, token: str, nonce: str | None = NONCE, code: str | None = CODE
) -> VerifiedIdentity:
    return await auth.providers[Provider.APPLE].authenticate(SsoCredentials(token, nonce, code))


# --- Google -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("claims", "nonce"),
    [
        (lambda: google_claims(), None),
        (lambda: google_claims(aud=ANDROID, azp=None), None),
        (lambda: google_claims(iss="accounts.google.com"), None),
        (lambda: google_claims(nonce=hashed(NONCE)), NONCE),
        (lambda: google_ios_claims(), NONCE),
        (lambda: google_ios_claims(aud=IOS), NONCE),
        (lambda: google_ios_claims(aud=IOS, azp=None), NONCE),
    ],
)
async def test_google_accepts(
    auth: AuthComponents, claims: Callable[[], dict[str, Any]], nonce: str | None
) -> None:
    """The claims are made when the test runs: `iat` must be recent."""
    identity = await google(auth, sign(claims()), nonce)
    assert identity == VerifiedIdentity(Provider.GOOGLE, "subject-1", "maria@example.com")


@pytest.mark.parametrize(
    ("claims", "nonce"),
    [
        pytest.param(lambda: google_ios_claims(), None, id="ios-without-nonce"),
        pytest.param(lambda: google_ios_claims(nonce=None), None, id="ios-token-without-nonce"),
        pytest.param(lambda: google_ios_claims(nonce=None), NONCE, id="ios-nonce-only-in-request"),
        pytest.param(lambda: google_ios_claims(nonce=NONCE), NONCE, id="ios-unhashed-nonce"),
        pytest.param(lambda: google_ios_claims(), "another-raw-nonce", id="ios-other-nonce"),
        pytest.param(lambda: google_claims(nonce=hashed(NONCE)), None, id="android-ignored-nonce"),
        pytest.param(lambda: google_claims(), NONCE, id="android-nonce-only-in-request"),
        pytest.param(lambda: google_claims(azp=WEB), None, id="issued-to-the-web-client"),
        pytest.param(lambda: google_claims(azp=None), None, id="web-audience-without-azp"),
        pytest.param(lambda: google_claims(azp="other.test"), None, id="issued-to-another-app"),
        pytest.param(lambda: google_claims(aud="other.test"), None, id="audience"),
        pytest.param(lambda: google_claims(aud=[WEB, "other.test"]), None, id="several-audiences"),
        pytest.param(lambda: google_claims(iss="https://evil.test"), None, id="issuer"),
        pytest.param(lambda: google_claims(sub=None), None, id="no-subject"),
        pytest.param(lambda: google_claims(sub=""), None, id="empty-subject"),
        pytest.param(lambda: google_claims(iat=None), None, id="no-iat"),
        pytest.param(lambda: google_claims(exp=None), None, id="no-exp"),
        pytest.param(
            lambda: google_claims(exp=datetime.now(UTC) - timedelta(minutes=2)), None, id="expired"
        ),
        pytest.param(
            lambda: google_claims(iat=datetime.now(UTC) + timedelta(hours=1)),
            None,
            id="from-the-future",
        ),
    ],
)
async def test_google_rejects(
    auth: AuthComponents, claims: Callable[[], dict[str, Any]], nonce: str | None
) -> None:
    """The claims are made when the test runs: `iat` must be recent."""
    with pytest.raises(AppError, match="invalid-id-token"):
        await google(auth, sign(claims()), nonce)


async def test_android_tokens_are_accepted_for_five_minutes(
    auth: AuthComponents, clock: FakeClock
) -> None:
    android, ios = sign(google_claims(iat=clock.now())), sign(google_ios_claims(iat=clock.now()))
    clock.advance(timedelta(minutes=5))
    await google(auth, android)
    clock.advance(timedelta(seconds=1))
    with pytest.raises(AppError, match="invalid-id-token"):
        await google(auth, android)
    await google(auth, ios, NONCE)  # The nonce binds this one, so its `exp` is enough.


@pytest.mark.parametrize("verified", [False, None, "false"])
async def test_unverified_email_is_dropped(auth: AuthComponents, verified: object) -> None:
    identity = await google(auth, sign(google_claims(email_verified=verified)))
    assert identity.email is None


def forged_tokens() -> dict[str, str]:
    claims = google_claims()
    public = rsa_key("provider-key").public_key()
    jwk = jwt.algorithms.RSAAlgorithm.to_jwk(public)
    header = {"kid": "provider-key"}
    return {
        "other-key": sign(claims, key="attacker", kid="provider-key"),
        "alg-none": jwt.encode(claims, "", algorithm="none", headers=header),
        "public-key-as-hmac": jwt.encode(claims, "0" * 32 + jwk, algorithm="HS256", headers=header),
        "no-kid": jwt.encode(claims, rsa_key("provider-key"), algorithm="RS256"),
        "garbage": "not-a-token",
        "empty-parts": "..",
    }


@pytest.mark.parametrize("name", forged_tokens())
async def test_forged_tokens_are_rejected(auth: AuthComponents, name: str) -> None:
    with pytest.raises(AppError, match="invalid-id-token"):
        await google(auth, forged_tokens()[name])


# --- JWKS cache -------------------------------------------------------------------------


async def test_jwks_is_cached(
    auth: AuthComponents, providers: FakeProviders, clock: FakeClock
) -> None:
    for _ in range(3):
        await google(auth, sign(google_claims()))
    assert providers.count(GOOGLE_JWKS_URL) == 1
    clock.advance(timedelta(hours=1))
    await google(auth, sign(google_ios_claims()), NONCE)
    assert providers.count(GOOGLE_JWKS_URL) == 2


async def test_cached_jwks_covers_a_24_hour_outage(
    auth: AuthComponents, providers: FakeProviders, clock: FakeClock
) -> None:
    token = sign(google_ios_claims(exp=datetime.now(UTC) + timedelta(days=2)))
    await google(auth, token, NONCE)
    providers.outage = unreachable
    clock.advance(timedelta(hours=23, minutes=59))
    await google(auth, token, NONCE)
    clock.advance(timedelta(minutes=1))
    with pytest.raises(AppError, match="provider-unavailable"):
        await google(auth, token, NONCE)
    providers.outage = None
    clock.advance(timedelta(minutes=1))
    await google(auth, token, NONCE)


@pytest.mark.parametrize(
    "outage",
    [
        unreachable,
        lambda _: httpx.Response(500),
        lambda _: httpx.Response(200, text="<html>"),
        lambda _: httpx.Response(200, json=[]),
        lambda _: httpx.Response(200, json={"keys": []}),
        lambda _: httpx.Response(200, json={"keys": [{"kty": "RSA", "kid": "x"}]}),
    ],
)
async def test_provider_outage_without_a_cache(
    auth: AuthComponents, providers: FakeProviders, outage: Any
) -> None:
    providers.outage = outage
    for _ in range(3):
        with pytest.raises(AppError, match="provider-unavailable") as error:
            await google(auth, sign(google_claims()))
        assert error.value.status == 503
    assert providers.count(GOOGLE_JWKS_URL) == 1  # An outage does not cause a request storm.


async def test_rotated_provider_key_is_picked_up(
    auth: AuthComponents, providers: FakeProviders, clock: FakeClock
) -> None:
    await google(auth, sign(google_claims()))
    providers.keys = ["new-key"]
    clock.advance(timedelta(minutes=1))
    await google(auth, sign(google_claims(), key="new-key"))
    with pytest.raises(AppError, match="invalid-id-token"):
        await google(auth, sign(google_claims()))


async def test_unknown_keys_do_not_flood_the_provider(
    auth: AuthComponents, providers: FakeProviders, clock: FakeClock
) -> None:
    await google(auth, sign(google_claims()))
    for number in range(5):
        with pytest.raises(AppError, match="invalid-id-token"):
            await google(auth, sign(google_claims(), kid=f"made-up-{number}"))
    assert providers.count(GOOGLE_JWKS_URL) == 1
    # During an outage the key may be a new one, so the answer is "try later".
    providers.outage = unreachable
    clock.advance(timedelta(minutes=1))
    with pytest.raises(AppError, match="provider-unavailable"):
        await google(auth, sign(google_claims(), kid="made-up"))
    await google(auth, sign(google_claims()))


# --- Apple ------------------------------------------------------------------------------


async def test_apple_exchanges_the_code_and_encrypts_the_refresh_token(
    providers: FakeProviders,
) -> None:
    old, new = (Fernet.generate_key().decode() for _ in range(2))
    auth = make_auth(providers, apple_token_encryption_keys=[new, old])
    identity = await apple(auth, sign(apple_claims(email_verified="true")))
    assert (identity.provider, identity.subject) == (Provider.APPLE, "subject-1")
    assert identity.email == "maria@example.com"

    stored = identity.apple_refresh_token_enc
    assert stored is not None
    assert "apple-refresh" not in stored
    assert Fernet(new).decrypt(stored) == b"apple-refresh"
    assert MultiFernet([Fernet(old), Fernet(new)]).decrypt(stored) == b"apple-refresh"

    form = providers.last_form() if providers.count(APPLE_TOKEN_URL) else {}
    assert (form["code"], form["client_id"]) == (CODE, BUNDLE)
    assert form["grant_type"] == "authorization_code"
    secret = jwt.decode(
        form["client_secret"],
        apple_key().public_key(),
        algorithms=["ES256"],
        audience="https://appleid.apple.com",
        issuer="TEAM",
    )
    assert secret["sub"] == BUNDLE
    assert jwt.get_unverified_header(form["client_secret"])["kid"] == "KEY"


@pytest.mark.parametrize(
    ("claims", "nonce", "code"),
    [
        (apple_claims(), None, CODE),
        (apple_claims(), NONCE, None),
        (apple_claims(), "another-raw-nonce", CODE),
        (apple_claims(nonce=None), NONCE, CODE),
        (apple_claims(aud="org.other.app"), NONCE, CODE),
        (apple_claims(iss="https://accounts.google.com"), NONCE, CODE),
    ],
)
async def test_apple_rejects(
    auth: AuthComponents,
    providers: FakeProviders,
    claims: dict[str, Any],
    nonce: str | None,
    code: str | None,
) -> None:
    with pytest.raises(AppError, match="invalid-id-token"):
        await apple(auth, sign(claims), nonce, code)
    assert providers.count(APPLE_TOKEN_URL) == 0


async def test_apple_code_of_someone_else_is_rejected(
    auth: AuthComponents, providers: FakeProviders
) -> None:
    providers.apple_subject = "subject-2"
    with pytest.raises(AppError, match="invalid-authorization-code"):
        await apple(auth, sign(apple_claims()))


@pytest.mark.parametrize(
    ("response", "code"),
    [
        ((400, {"error": "invalid_grant"}), "invalid-authorization-code"),
        ((400, {"error": "invalid_client"}), "provider-unavailable"),
        ((400, {}), "provider-unavailable"),
        ((400, []), "provider-unavailable"),
        ((500, {}), "provider-unavailable"),
        ((200, {}), "provider-unavailable"),
        ((200, {"refresh_token": "", "id_token": "x"}), "provider-unavailable"),
    ],
)
async def test_apple_exchange_failures(
    auth: AuthComponents, providers: FakeProviders, response: tuple[int, Any], code: str
) -> None:
    providers.token_response = response
    with pytest.raises(AppError, match=code):
        await apple(auth, sign(apple_claims()))


async def test_apple_token_endpoint_unreachable(
    auth: AuthComponents, providers: FakeProviders
) -> None:
    with pytest.raises(AppError, match="invalid-id-token"):
        await apple(auth, "warm-up")
    await auth.providers[Provider.APPLE].authenticate(
        SsoCredentials(sign(apple_claims()), NONCE, CODE)
    )
    providers.outage = unreachable
    with pytest.raises(AppError, match="provider-unavailable"):
        await apple(auth, sign(apple_claims()))


# --- wiring -----------------------------------------------------------------------------


def test_providers_without_credentials_are_off(providers: FakeProviders) -> None:
    off: dict[str, Any] = {
        "google_web_client_id": None,
        "google_ios_client_id": None,
        "google_android_client_ids": [],
        "apple_bundle_id": None,
        "apple_team_id": None,
        "apple_key_id": None,
        "apple_private_key": None,
        "apple_token_encryption_keys": [],
        "jwt_signing_keys": {},
    }
    auth = make_auth(providers, **off)
    assert auth.providers == {}
    assert auth.access_tokens  # An ephemeral key, outside production.


def test_one_line_private_key_is_accepted(providers: FakeProviders) -> None:
    auth = make_auth(providers, apple_private_key=pem(apple_key()).replace("\n", "\\n"))
    assert Provider.APPLE in auth.providers


@pytest.mark.parametrize("field", ["apple_private_key", "apple_token_encryption_keys"])
def test_malformed_apple_secrets_fail_at_startup(providers: FakeProviders, field: str) -> None:
    bad: Any = "not-a-key" if field == "apple_private_key" else ["not-a-key"]
    with pytest.raises((ValueError, jwt.InvalidKeyError)) as error:
        make_auth(providers, None, **{field: bad})
    assert "not-a-key" not in str(error.value)


def test_credentials_are_not_in_reprs() -> None:
    shown = repr(SsoCredentials("the-token", "the-nonce", "the-code")) + repr(
        VerifiedIdentity(Provider.APPLE, "the-subject", "the-email", "the-secret")
    )
    settings = repr(make_auth_settings())
    assert "the-" not in shown
    assert "1" * 32 not in settings
    assert "PRIVATE" not in json.dumps(settings)
