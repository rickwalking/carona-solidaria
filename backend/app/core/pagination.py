"""Cursor pagination, shared by every list endpoint (plan section 6)."""

import base64
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from http import HTTPStatus
from typing import Annotated

from fastapi import Query
from pydantic import BaseModel, Field

from app.core.errors import AppError

PageLimit = Annotated[int, Query(ge=1, le=100)]
PageCursor = Annotated[
    str | None, Query(max_length=200, description="`next_cursor` of the previous page.")
]


class InvalidCursorError(AppError):
    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "invalid-cursor"


@dataclass(frozen=True, slots=True)
class Cursor:
    """Position of the last item of a page, in a list ordered by an instant and then by id."""

    at: datetime
    id: uuid.UUID

    def encode(self) -> str:
        return base64.urlsafe_b64encode(f"{self.at.isoformat()}|{self.id}".encode()).decode()

    @classmethod
    def decode(cls, value: str) -> Cursor:
        try:
            at, _, item_id = base64.urlsafe_b64decode(value).decode().partition("|")
            instant = datetime.fromisoformat(at)
            if instant.tzinfo is None:
                raise InvalidCursorError
            return cls(instant.astimezone(UTC), uuid.UUID(item_id))
        except (ValueError, OverflowError) as exc:
            raise InvalidCursorError from exc


class Page[T](BaseModel):
    items: list[T]
    next_cursor: str | None = Field(description="Null on the last page.")
