"""Which handler reacts to which message, and which tasks run periodically."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.shared.events import Message

# Both get a session of their own. The worker commits it when they return; they may also
# commit themselves. Both must be idempotent.
type Handler[M: Message] = Callable[[AsyncSession, M], Awaitable[None]]
type Task = Callable[[AsyncSession], Awaitable[None]]


class UnknownMessageError(Exception):
    """The body is not a message, or no handler is subscribed to its type."""


@dataclass(frozen=True, slots=True)
class Subscription:
    name: str
    handler: Handler[Any]


@dataclass(frozen=True, slots=True)
class PeriodicTask:
    name: str
    interval: timedelta
    run: Task


class Registry:
    def __init__(self) -> None:
        self._types: dict[str, type[Message]] = {}
        self._subscriptions: dict[str, list[Subscription]] = {}
        self.tasks: list[PeriodicTask] = []

    def subscribe[M: Message](self, message_type: type[M], handler: Handler[M]) -> None:
        """Run `handler` for every message of this type."""
        name = message_type.__name__
        if self._types.setdefault(name, message_type) is not message_type:
            raise ValueError(f"two message types are named {name}")
        handler_name = getattr(handler, "__qualname__", type(handler).__qualname__)
        self._subscriptions.setdefault(name, []).append(
            Subscription(f"{handler.__module__}.{handler_name}", handler)
        )

    def every(self, interval: timedelta, name: str, run: Task) -> None:
        """Run a task when the worker starts, and then on this interval."""
        if any(task.name == name for task in self.tasks):
            raise ValueError(f"two periodic tasks are named {name}")
        self.tasks.append(PeriodicTask(name, interval, run))

    def resolve(self, body: Any) -> tuple[Message, list[Subscription]]:
        """Decode a queue message and find its handlers."""
        name = body.get("type") if isinstance(body, dict) else None
        message_type = self._types.get(name) if isinstance(name, str) else None
        if message_type is None:
            raise UnknownMessageError
        message = message_type.model_validate(body.get("data"))
        return message, self._subscriptions[message_type.__name__]
