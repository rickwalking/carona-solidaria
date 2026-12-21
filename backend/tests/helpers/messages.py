"""Test-only messages: the real ones arrive with their contexts."""

import uuid
from enum import StrEnum

from app.shared.events import DomainEvent, Job


class Reason(StrEnum):
    WEATHER = "weather"


class SomethingHappened(DomainEvent):
    thing_id: uuid.UUID
    reason: Reason | None = None


class DoSomething(Job):
    thing_id: uuid.UUID
