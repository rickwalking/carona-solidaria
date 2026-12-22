"""Messages that membership publishes. `service` re-exports them for other contexts."""

import uuid

from app.shared.events import DomainEvent, Job


class MemberSuspended(DomainEvent):
    """A coordinator, or the member's own withdrawal of consent, closed the account."""

    member_id: uuid.UUID


class ContinueDeletion(Job):
    """Run the due deletion steps of a member, and try the ones that had given up again."""

    member_id: uuid.UUID
