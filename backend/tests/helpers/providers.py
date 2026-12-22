"""Google and Apple, faked at the HTTP transport. Every key is generated at run time."""

import hashlib
import json
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from functools import cache
from typing import Any
from urllib.parse import parse_qs

import httpx
import jwt
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa

from app.core.auth import AuthComponents, build_auth
from app.core.identity import (
    APPLE_JWKS_URL,
    APPLE_REVOKE_URL,
    APPLE_TOKEN_URL,
    GOOGLE_JWKS_URL,
)
from app.core.settings import Settings
from app.core.web_sign_in import GOOGLE_TOKEN_URL
from app.shared.clock import Clock
from tests.helpers.settings import make_settings

WEB, IOS, ANDROID = "web.test", "ios.test", "android.test"
BUNDLE = "org.church.carona"
NONCE = "a-raw-nonce-of-the-app"
CODE = "one-time-code"


@cache
def rsa_key(name: str) -> rsa.RSAPrivateKey:
    """One key per name for the whole run: generating them is slow."""
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


@cache
def apple_key() -> ec.EllipticCurvePrivateKey:
    return ec.generate_private_key(ec.SECP256R1())


def pem(key: rsa.RSAPrivateKey | ec.EllipticCurvePrivateKey) -> str:
    return key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode()


def hashed(nonce: str) -> str:
    return hashlib.sha256(nonce.encode()).hexdigest()


def sign(claims: dict[str, Any], *, key: str = "provider-key", kid: str | None = None) -> str:
    return jwt.encode(claims, rsa_key(key), algorithm="RS256", headers={"kid": kid or key})


def _claims(issuer: str, audience: str, overrides: dict[str, Any]) -> dict[str, Any]:
    now = datetime.now(UTC)
    claims = {
        "iss": issuer,
        "aud": audience,
        "sub": "subject-1",
        "iat": now,
        "exp": now + timedelta(hours=1),
        "email": "maria@example.com",
        "email_verified": True,
    } | overrides
    return {name: value for name, value in claims.items() if value is not None}


def google_claims(**overrides: Any) -> dict[str, Any]:
    """An Android token. A claim set to None is left out."""
    return _claims("https://accounts.google.com", WEB, {"azp": ANDROID} | overrides)


def google_ios_claims(**overrides: Any) -> dict[str, Any]:
    return google_claims(**({"azp": IOS, "nonce": hashed(NONCE)} | overrides))


def apple_claims(**overrides: Any) -> dict[str, Any]:
    return _claims("https://appleid.apple.com", BUNDLE, {"nonce": hashed(NONCE)} | overrides)


def apple_notification(kind: str, at: datetime, **overrides: Any) -> str:
    """As Apple documents it: no `exp`, `sub` only inside the event."""
    event = {"type": kind, "sub": "subject-1", "event_time": int(at.timestamp())} | overrides
    issuer = "https://appleid.apple.com"
    return sign({"iss": issuer, "aud": BUNDLE, "iat": at, "jti": "n-1", "events": event})


class FakeProviders:
    """What the providers' servers answer, and every request they got."""

    def __init__(self) -> None:
        self.keys = ["provider-key"]
        self.requests: list[httpx.Request] = []
        self.outage: Callable[[httpx.Request], httpx.Response] | None = None
        self.token_response: tuple[int, Any] | None = None
        self.apple_subject = "subject-1"
        self.revoke_status = 200
        # The ID token that the console's code exchange returns, from either provider.
        self.web_id_token: str | None = None

    def http(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self._handle))

    def count(self, url: str) -> int:
        return sum(str(request.url) == url for request in self.requests)

    def last_form(self) -> dict[str, str]:
        return {k: v[0] for k, v in parse_qs(self.requests[-1].content.decode()).items()}

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.outage:
            return self.outage(request)
        if str(request.url) in (GOOGLE_JWKS_URL, APPLE_JWKS_URL):
            return httpx.Response(200, json={"keys": [self._jwk(name) for name in self.keys]})
        if str(request.url) == APPLE_REVOKE_URL:
            return httpx.Response(self.revoke_status)
        if self.web_id_token and str(request.url) in (GOOGLE_TOKEN_URL, APPLE_TOKEN_URL):
            return httpx.Response(200, json={"id_token": self.web_id_token})
        assert str(request.url) == APPLE_TOKEN_URL
        status, body = self.token_response or (
            200,
            {
                "refresh_token": "apple-refresh",
                "id_token": sign(apple_claims(sub=self.apple_subject)),
            },
        )
        return httpx.Response(status, json=body)

    @staticmethod
    def _jwk(name: str) -> dict[str, Any]:
        public = jwt.algorithms.RSAAlgorithm.to_jwk(rsa_key(name).public_key())
        return {**json.loads(public), "kid": name, "alg": "RS256", "use": "sig"}


def unreachable(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("no route to host", request=request)


def make_auth_settings(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "jwt_signing_keys": {"k1": "1" * 32},
        "google_web_client_id": WEB,
        "google_ios_client_id": IOS,
        "google_android_client_ids": [ANDROID],
        "apple_bundle_id": BUNDLE,
        "apple_team_id": "TEAM",
        "apple_key_id": "KEY",
        "apple_private_key": pem(apple_key()),
        "apple_token_encryption_keys": [Fernet.generate_key().decode()],
    }
    return make_settings(**(values | overrides))


def make_auth(
    providers: FakeProviders, clock: Clock | None = None, **overrides: Any
) -> AuthComponents:
    return build_auth(make_auth_settings(**overrides), providers.http(), clock)
