"""Every context that keeps personal data, for the deletion, the purge and the export.

The API, the worker and the CLI read this one list, so none of them can miss a context. How
to write an entry: `backend/CLAUDE.md`, "Personal data: export and deletion".
"""

from app.core.system.idempotency import export_member_answers, purge_member_answers
from app.modules.membership.service import PersonalData

# The stored answers of `Idempotency-Key` requests. They live for 24 hours.
RECENT_REQUESTS = PersonalData(
    name="recent_requests", export=export_member_answers, purge=purge_member_answers
)


def build_holders() -> tuple[PersonalData, ...]:
    """Membership's own data is built in. The others arrive with their stories:

    return (RECENT_REQUESTS, caronas.PERSONAL_DATA, notifications.PERSONAL_DATA)
    """
    return (RECENT_REQUESTS,)
