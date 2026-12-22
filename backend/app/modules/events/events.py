"""Domain events of the Events context. `service` re-exports them for other contexts."""

import uuid

from app.shared.events import DomainEvent


class EventPublished(DomainEvent):
    """A coordinator added a church event."""

    # Not `event_id`: that one identifies the message.
    church_event_id: uuid.UUID


class EventRescheduled(DomainEvent):
    """Its start or its end moved."""

    church_event_id: uuid.UUID


class EventCancelled(DomainEvent):
    """A coordinator cancelled a church event."""

    church_event_id: uuid.UUID
