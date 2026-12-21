"""Messages that membership publishes."""

import uuid

from app.shared.events import Job


class ContinueDeletion(Job):
    """Run the due deletion steps of a member, and try the ones that had given up again."""

    member_id: uuid.UUID
