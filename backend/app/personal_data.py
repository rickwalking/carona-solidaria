"""Every context that keeps personal data, for the deletion, the purge and the export.

The API, the worker and the CLI read this one list, so none of them can miss a context. How
to write an entry: `backend/CLAUDE.md`, "Personal data: export and deletion".
"""

from app.core.system.audit import export_actor_entries, forget_actor
from app.core.system.idempotency import export_member_answers, purge_member_answers
from app.modules.caronas import service as caronas
from app.modules.events import service as events
from app.modules.membership.service import ADMIN_SESSIONS, SAFETY_DATA, PersonalData
from app.modules.notifications import service as notifications

# The stored answers of `Idempotency-Key` requests. They live for 24 hours.
RECENT_REQUESTS = PersonalData(
    name="recent_requests", export=export_member_answers, purge=purge_member_answers
)
# The address and browser of coordinators, next to what they did. Entries live for a year.
AUDIT_LOG = PersonalData(name="admin_actions", export=export_actor_entries, purge=forget_actor)


def build_holders() -> tuple[PersonalData, ...]:
    """Membership's own data is built in."""
    return (
        RECENT_REQUESTS,
        ADMIN_SESSIONS,
        SAFETY_DATA,
        AUDIT_LOG,
        events.PERSONAL_DATA,
        caronas.PERSONAL_DATA,
        notifications.PERSONAL_DATA,
    )
