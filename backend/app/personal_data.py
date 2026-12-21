"""Every context that keeps personal data, for the deletion, the purge and the export.

The API, the worker and the CLI read this one list, so none of them can miss a context. How
to write an entry: `backend/CLAUDE.md`, "Personal data: export and deletion".
"""

from app.modules.membership.service import PersonalData


def build_holders() -> tuple[PersonalData, ...]:
    """Membership's own data is built in. The others arrive with their stories:

    return (caronas.PERSONAL_DATA, notifications.PERSONAL_DATA)
    """
    return ()
