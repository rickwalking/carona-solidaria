"""Domain events and jobs, and the helper that publishes them (ADR 0008).

    class BookingAccepted(DomainEvent):
        booking_id: uuid.UUID

    await publish(session, offer.pull_events())  # then commit

A message carries IDs and enums only (ADR 0009): the class itself refuses to be defined
with any other field type. Handlers load the current state.
"""

import uuid
from collections.abc import Iterable
from enum import StrEnum
from types import NoneType, UnionType
from typing import Any, ClassVar, Protocol, Union, get_args, get_origin

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Executable, cast, func, select
from sqlalchemy.dialects.postgresql import JSONB

from app.shared.ids import new_id
from app.shared.queues import DEAD_LETTER_QUEUES, Queue


def _is_id_or_enum(annotation: Any) -> bool:
    if get_origin(annotation) in (Union, UnionType):
        required = [arg for arg in get_args(annotation) if arg is not NoneType]
        return len(required) == 1 and _is_id_or_enum(required[0])
    return isinstance(annotation, type) and (
        annotation is uuid.UUID or issubclass(annotation, StrEnum)
    )


def _encode(value: object) -> str | None:
    """Second barrier, for values that skipped validation (`model_construct`)."""
    if value is None:
        return None
    if isinstance(value, uuid.UUID | StrEnum):
        return str(value)
    raise TypeError(f"{type(value).__name__} is not allowed in a message")


class Message(BaseModel):
    """Base of `DomainEvent` and `Job`. The class name identifies the type on the queue."""

    model_config = ConfigDict(frozen=True, extra="forbid", hide_input_in_errors=True)

    queue: ClassVar[Queue]
    # The idempotency key of every handler: a message can be delivered more than once.
    event_id: uuid.UUID = Field(default_factory=new_id)

    @classmethod
    def __pydantic_init_subclass__(cls, **kwargs: Any) -> None:
        super().__pydantic_init_subclass__(**kwargs)
        for name, field in cls.model_fields.items():
            if not _is_id_or_enum(field.annotation):
                raise TypeError(
                    f"{cls.__name__}.{name}: only uuid.UUID and StrEnum fields (or None)"
                )

    def to_queue(self) -> dict[str, Any]:
        data = {name: _encode(getattr(self, name)) for name in type(self).model_fields}
        return {"type": type(self).__name__, "data": data}


class DomainEvent(Message):
    """Something that happened. Other contexts subscribe to it."""

    queue = Queue.DOMAIN_EVENTS


class Job(Message):
    """Work to run later, with the same delivery guarantees as an event."""

    queue = Queue.JOBS


class RecordsEvents:
    """Mixin for aggregates: behavior methods record events, the service publishes them."""

    def record_event(self, event: DomainEvent) -> None:
        # Not a class attribute: SQLAlchemy does not call `__init__` on loaded objects.
        self.__dict__.setdefault("_recorded_events", []).append(event)

    def pull_events(self) -> list[DomainEvent]:
        """Return the recorded events and forget them."""
        events: list[DomainEvent] = self.__dict__.pop("_recorded_events", [])
        return events


class _Session(Protocol):
    """What `publish` needs from an `AsyncSession`, which the kernel must not import."""

    async def execute(self, statement: Executable, /) -> Any: ...


async def publish(session: _Session, messages: Iterable[Message]) -> None:
    """Send messages inside the session's transaction: they exist only if it commits."""
    for message in messages:
        body = cast(message.to_queue(), JSONB)
        await session.execute(select(func.pgmq.send(message.queue.value, body)))


async def dead_letter(
    session: _Session, message: Message, *, handler: str, last_error: str, failed_at: str
) -> None:
    """Put a message straight into its dead-letter queue, for work that keeps its own retry
    schedule and has given up. Replaying the message must start that work again."""
    headers = {"handler": handler, "last_error": last_error, "failed_at": failed_at}
    await session.execute(
        select(
            func.pgmq.send(
                DEAD_LETTER_QUEUES[message.queue].value,
                cast(message.to_queue(), JSONB),
                cast(headers, JSONB),
            )
        )
    )
