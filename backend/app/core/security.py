"""HTTP security primitives. CS-004 builds the member dependencies on top of them."""

from collections.abc import Mapping
from http import HTTPStatus
from typing import Annotated, ClassVar

from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.errors import AppError

_bearer = HTTPBearer(auto_error=False)


class NotAuthenticatedError(AppError):
    status = HTTPStatus.UNAUTHORIZED
    code = "not-authenticated"
    headers: ClassVar[Mapping[str, str] | None] = {"WWW-Authenticate": "Bearer"}


async def get_bearer_token(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> str:
    """The raw access token, or 401. It does not verify the token."""
    if credentials is None or not credentials.credentials:
        raise NotAuthenticatedError
    return credentials.credentials
