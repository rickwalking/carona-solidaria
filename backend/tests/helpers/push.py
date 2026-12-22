"""A push service that never leaves the process, and alerts that remember."""

import asyncio
from collections.abc import Callable, Sequence
from typing import Any

from app.core.push import (
    Accepted,
    Delivered,
    NotSent,
    Outcome,
    PushMessage,
    PushUnavailableError,
    Receipt,
    Unknown,
)


class ProcessDiedError(BaseException):
    """Stands for a crash: not an `Exception`, so that no code can recover from it."""


class FakePush:
    """Takes everything, unless `answer` says otherwise. Receipts exist once a test adds them."""

    def __init__(self) -> None:
        self.messages: list[PushMessage] = []
        self.answer: Callable[[PushMessage], Outcome] | None = None
        self.crash_before = self.crash_after = False
        self.ready_receipts: dict[str, Receipt] = {}
        self.receipts_down = self.crash_on_receipts = False
        self.receipt_calls = 0

    async def send(self, messages: Sequence[PushMessage]) -> list[Outcome]:
        await asyncio.sleep(0)
        if self.crash_before:
            raise ProcessDiedError
        first = len(self.messages)
        self.messages += messages
        if self.crash_after:
            raise ProcessDiedError
        if self.answer is not None:
            return [self.answer(message) for message in messages]
        return [Accepted(f"ticket-{first + number}") for number in range(len(messages))]

    async def receipts(self, ticket_ids: Sequence[str]) -> dict[str, Receipt]:
        self.receipt_calls += 1
        if self.crash_on_receipts:
            raise ProcessDiedError
        if self.receipts_down:
            raise PushUnavailableError
        return {t: self.ready_receipts[t] for t in ticket_ids if t in self.ready_receipts}

    def confirm_all(self) -> None:
        self.ready_receipts = {f"ticket-{n}": Delivered() for n in range(len(self.messages))}

    @property
    def tokens(self) -> list[str]:
        return [message.token for message in self.messages]

    @property
    def titles(self) -> list[str]:
        return [message.title for message in self.messages]


def no_answer(_message: PushMessage) -> Outcome:
    return Unknown()


def out_of_reach(_message: PushMessage) -> Outcome:
    return NotSent()


class RecordingAlerts:
    def __init__(self) -> None:
        self.active: dict[str, dict[str, Any]] = {}

    def report(self, key: str, message: str, **extra: Any) -> None:
        self.active[key] = extra

    def clear(self, key: str) -> None:
        self.active.pop(key, None)
