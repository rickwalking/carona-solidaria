"""Domain events of the Events context. `service` re-exports them for other contexts."""

import uuid

from app.shared.events import DomainEvent


class EventCancelled(DomainEvent):
    """A coordinator cancelled a church event."""

    # Not `event_id`: that one identifies the message.
    church_event_id: uuid.UUID
