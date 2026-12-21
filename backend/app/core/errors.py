"""RFC 9457 problem+json errors. Messages are stable codes; the app translates them."""

from collections.abc import Mapping, Sequence
from http import HTTPStatus
from typing import Any, ClassVar

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException

from app.core.logging import request_id_var

PROBLEM_MEDIA_TYPE = "application/problem+json"


class InvalidParam(BaseModel):
    location: list[str | int]
    code: str


class Problem(BaseModel):
    """Error body of every endpoint. `type` is the code that clients switch on."""

    type: str
    title: str
    status: int
    request_id: str | None = None
    errors: list[InvalidParam] | None = None


class AppError(Exception):
    """Base of the errors that services raise. Subclasses set `status` and `code`."""

    status: HTTPStatus = HTTPStatus.INTERNAL_SERVER_ERROR
    code: str = "internal-error"
    headers: ClassVar[Mapping[str, str] | None] = None

    def __init__(self) -> None:
        super().__init__(self.code)


def problem_response(
    status: int,
    code: str,
    *,
    headers: Mapping[str, str] | None = None,
    errors: Sequence[InvalidParam] | None = None,
) -> JSONResponse:
    problem = Problem(
        type=code,
        title=HTTPStatus(status).phrase,
        status=status,
        request_id=request_id_var.get(),
        errors=list(errors) if errors is not None else None,
    )
    return JSONResponse(
        problem.model_dump(mode="json", exclude_none=True),
        status_code=status,
        headers=dict(headers) if headers else None,
        media_type=PROBLEM_MEDIA_TYPE,
    )


def problem_doc(description: str) -> dict[str, Any]:
    """OpenAPI `responses` entry for an error (`openapi.py` fixes its media type)."""
    return {"model": Problem, "description": description}


async def _on_app_error(_request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, AppError)  # noqa: S101 -- narrows the handler signature (CS-002)
    return problem_response(exc.status, exc.code, headers=exc.headers)


async def _on_http_exception(_request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, HTTPException)  # noqa: S101 -- narrows the signature (CS-002)
    # `detail` is free text, so it is dropped: the status gives the code.
    code = HTTPStatus(exc.status_code).phrase.lower().replace(" ", "-")
    return problem_response(exc.status_code, code, headers=exc.headers)


async def _on_validation_error(_request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)  # noqa: S101 -- narrows it (CS-002)
    # Only where and which rule. The rejected input can be personal data.
    errors = [InvalidParam(location=list(e["loc"]), code=e["type"]) for e in exc.errors()]
    return problem_response(HTTPStatus.UNPROCESSABLE_CONTENT, "validation-error", errors=errors)


def register_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(AppError, _on_app_error)
    app.add_exception_handler(HTTPException, _on_http_exception)
    app.add_exception_handler(RequestValidationError, _on_validation_error)
