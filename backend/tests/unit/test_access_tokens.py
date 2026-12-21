from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
import pytest

from app.core.access_tokens import AccessClaims, AccessTokens
from app.core.security import NotAuthenticatedError
from app.shared.ids import new_id

OLD, NEW = "o" * 32, "n" * 32
CLAIMS = AccessClaims(new_id(), new_id())


def test_round_trip_lasts_fifteen_minutes() -> None:
    tokens = AccessTokens({"new": NEW})
    now = datetime.now(UTC)
    assert tokens.verify(tokens.issue(CLAIMS, now)) == CLAIMS
    assert tokens.verify(tokens.issue(CLAIMS, now - timedelta(minutes=14))) == CLAIMS
    with pytest.raises(NotAuthenticatedError):
        tokens.verify(tokens.issue(CLAIMS, now - timedelta(minutes=15, seconds=1)))


def test_key_rotation() -> None:
    before = AccessTokens({"old": OLD}).issue(CLAIMS, datetime.now(UTC))
    both = AccessTokens({"new": NEW, "old": OLD})
    assert both.verify(before) == CLAIMS
    assert jwt.get_unverified_header(both.issue(CLAIMS, datetime.now(UTC)))["kid"] == "new"
    with pytest.raises(NotAuthenticatedError):
        AccessTokens({"new": NEW}).verify(before)


def forge(
    *, key: str = NEW, algorithm: str = "HS256", header: dict[str, Any] | None = None, **claims: Any
) -> str:
    now = datetime.now(UTC)
    payload = {
        "iss": "carona-api",
        "aud": "carona-api",
        "sub": str(CLAIMS.member_id),
        "fam": str(CLAIMS.family_id),
        "iat": now,
        "exp": now + timedelta(minutes=1),
    } | claims
    return jwt.encode(
        {k: v for k, v in payload.items() if v is not None},
        key,
        algorithm=algorithm,
        headers={"kid": "new", "typ": "at+jwt"} | (header or {}),
    )


def test_forge_helper_makes_valid_tokens() -> None:
    assert AccessTokens({"new": NEW}).verify(forge()) == CLAIMS


@pytest.mark.parametrize(
    "token",
    [
        "garbage",
        forge(key=OLD),
        forge(key="", algorithm="none"),
        forge(key="n" * 64, algorithm="HS512"),
        forge(header={"typ": "JWT"}),
        forge(header={"kid": "unknown"}),
        forge(aud="other"),
        forge(iss="other"),
        forge(sub=None),
        forge(fam=None),
        forge(exp=None),
        forge(sub="not-a-uuid"),
    ],
)
def test_forged_tokens_are_rejected(token: str) -> None:
    with pytest.raises(NotAuthenticatedError):
        AccessTokens({"new": NEW}).verify(token)
