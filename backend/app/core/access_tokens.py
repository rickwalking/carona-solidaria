"""Access tokens: short-lived HS256 JWTs, with key rotation through `kid` (ADR 0004)."""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta

import jwt

from app.core.security import NotAuthenticatedError

ACCESS_TOKEN_TTL = timedelta(minutes=15)
ALGORITHM = "HS256"
ISSUER = AUDIENCE = "carona-api"
# A distinct `typ`, so no other JWT we may ever sign passes as an access token.
TOKEN_TYPE = "at+jwt"  # noqa: S105 -- a media type, not a credential (CS-004)


@dataclass(frozen=True, slots=True)
class AccessClaims:
    member_id: uuid.UUID
    family_id: uuid.UUID


class AccessTokens:
    def __init__(self, keys: Mapping[str, str]) -> None:
        """`keys` by `kid`: the first one signs, all of them verify."""
        self._keys = dict(keys)
        self._signing_kid = next(iter(self._keys))

    def issue(self, claims: AccessClaims, now: datetime) -> str:
        return jwt.encode(
            {
                "iss": ISSUER,
                "aud": AUDIENCE,
                "sub": str(claims.member_id),
                "fam": str(claims.family_id),
                "iat": now,
                "exp": now + ACCESS_TOKEN_TTL,
            },
            self._keys[self._signing_kid],
            algorithm=ALGORITHM,
            headers={"kid": self._signing_kid, "typ": TOKEN_TYPE},
        )

    def verify(self, token: str) -> AccessClaims:
        try:
            header = jwt.get_unverified_header(token)
            if header.get("typ") != TOKEN_TYPE:
                raise NotAuthenticatedError
            payload = jwt.decode(
                token,
                self._keys[header["kid"]],
                algorithms=[ALGORITHM],
                audience=AUDIENCE,
                issuer=ISSUER,
                options={"require": ["exp", "iat", "sub", "fam"]},
            )
            return AccessClaims(uuid.UUID(payload["sub"]), uuid.UUID(payload["fam"]))
        except (jwt.PyJWTError, KeyError, ValueError, TypeError, AttributeError) as exc:
            raise NotAuthenticatedError from exc
