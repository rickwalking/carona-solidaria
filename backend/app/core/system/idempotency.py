"""`Idempotency-Key` for member mutations (plan section 6, EC-B7).

A route opts in with `IdempotentRoute` and the `guard_mutation` dependency (membership):

    router = APIRouter(prefix="/offers", route_class=IdempotentRoute)

    @router.post("", dependencies=[Depends(guard_mutation)])

The key, the change and the answer are committed in one transaction, so a key exists only
together with its effect. A repeated request waits for the first one and gets its answer.
"""

import hashlib
import json
import re
import uuid
from collections.abc import Callable, Coroutine
from http import HTTPStatus
from typing import Any, ClassVar

from fastapi import Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.exceptions import HTTPException

from app.core.db import SingleTransaction
from app.core.errors import AppError
from app.core.system.repository import IdempotencyRepository

HEADER = "Idempotency-Key"
REPLAYED_HEADER = "Idempotency-Replayed"
KEY_PATTERN = r"[\x21-\x7e]{1,128}"
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


class InvalidIdempotencyKeyError(AppError):
    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "invalid-idempotency-key"


class IdempotencyKeyReusedError(AppError):
    """The key belongs to a different request."""

    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "idempotency-key-reused"


class RequestInProgressError(AppError):
    """The first request with this key is still running. 503 and not 409: the outcome is
    unknown, so the app must retry with the same key."""

    status = HTTPStatus.SERVICE_UNAVAILABLE
    code = "request-in-progress"
    headers: ClassVar[dict[str, str]] = {"Retry-After": "5"}


class _AlreadyAnsweredError(Exception):
    """Leaves the dependencies with the stored answer. `IdempotentRoute` catches it."""

    def __init__(self, status: int, body: Any) -> None:
        super().__init__()
        self.status, self.body = status, body

    def response(self) -> Response:
        headers = {REPLAYED_HEADER: "true"}
        if self.status == HTTPStatus.NO_CONTENT:
            return Response(status_code=self.status, headers=headers)
        return JSONResponse(self.body, self.status, headers)


class _Reservation:
    """The key this request holds until it is answered."""

    def __init__(self, repository: IdempotencyRepository, member_id: uuid.UUID, key: str) -> None:
        self._repository, self._member_id, self._key = repository, member_id, key

    async def complete(self, response: Response) -> None:
        body = json.loads(bytes(response.body)) if response.body else None
        await self._repository.complete(self._member_id, self._key, response.status_code, body)

    async def release(self) -> None:
        await self._repository.release(self._member_id, self._key)


async def _hash(request: Request) -> bytes:
    """What makes two requests the same: method, path, query and body."""
    target = [request.method, request.url.path, request.url.query]
    return hashlib.sha256(json.dumps(target).encode() + await request.body()).digest()


async def reserve_key(request: Request, session: AsyncSession, member_id: uuid.UUID) -> None:
    """Take the request's key for this member, if it sent one. Keys are per member."""
    key = request.headers.get(HEADER)
    if key is None:
        return
    if not re.fullmatch(KEY_PATTERN, key):
        raise InvalidIdempotencyKeyError
    request_hash = await _hash(request)
    repository = IdempotencyRepository(session)
    reserved = await repository.reserve(member_id, key, request_hash)
    if reserved is None:
        raise RequestInProgressError
    if not reserved:
        stored = await repository.get(member_id, key)
        if stored.request_hash != request_hash:
            raise IdempotencyKeyReusedError
        raise _AlreadyAnsweredError(stored.response_status, stored.response_body)
    # Set by `IdempotentRoute`. On any other route this fails, instead of losing the answer.
    request.state.reservations.append(_Reservation(repository, member_id, key))


def _is_outcome_unknown(error: AppError | HTTPException | RequestValidationError) -> bool:
    """The app repeats a 5xx with the same key, so it must leave nothing behind."""
    if isinstance(error, AppError):
        return error.status >= HTTPStatus.INTERNAL_SERVER_ERROR
    if isinstance(error, HTTPException):
        return error.status_code >= HTTPStatus.INTERNAL_SERVER_ERROR
    return False


class IdempotentRoute(APIRoute):
    """Answers a repeated `Idempotency-Key` with the first answer.

    Only success is stored. An error frees the key, so a retry runs again; a 5xx also undoes
    what the service committed.
    """

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handle = super().get_route_handler()

        async def handle_once(request: Request) -> Response:
            if request.method in SAFE_METHODS or HEADER not in request.headers:
                return await handle(request)
            # From here on, `commit()` in a service does not end the transaction.
            transaction = request.state.transaction = SingleTransaction()
            reservations: list[_Reservation] = []
            request.state.reservations = reservations
            try:
                response = await handle(request)
            except _AlreadyAnsweredError as answered:
                return answered.response()
            except (AppError, HTTPException, RequestValidationError) as error:
                if _is_outcome_unknown(error):
                    raise
                # The service decided: what it committed before raising stays.
                for reservation in reservations:
                    await reservation.release()
                await transaction.commit()
                raise
            for reservation in reservations:
                await reservation.complete(response)
            await transaction.commit()
            return response

        return handle_once


async def purge_idempotency_keys(session: AsyncSession) -> None:
    """Periodic task: answers can hold personal data, so they are kept for 24 hours only."""
    await IdempotencyRepository(session).purge_expired()


async def export_member_answers(session: AsyncSession, member_id: uuid.UUID) -> dict[str, Any]:
    """For the export of the member's data."""
    rows = await IdempotencyRepository(session).list_answers(member_id)
    return {
        "answers": [
            {"created_at": row.created_at, "status": row.response_status, "body": row.response_body}
            for row in rows
        ]
    }


async def purge_member_answers(session: AsyncSession, member_id: uuid.UUID) -> None:
    """For the purge of the account. The caller commits."""
    await IdempotencyRepository(session).purge_member(member_id)
