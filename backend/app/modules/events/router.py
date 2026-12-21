"""Church events, read-only: coordinators manage them in the admin console (CS-006)."""

import uuid

from fastapi import APIRouter

from app.core.errors import problem_doc
from app.core.pagination import PageCursor, PageLimit
from app.modules.events.deps import Events
from app.modules.events.schemas import EventPage, EventRead
from app.modules.membership.deps import ApprovedUser

router = APIRouter(
    prefix="/events",
    tags=["events"],
    responses={
        401: problem_doc("`not-authenticated`"),
        403: problem_doc("`member-not-approved` or `consent-required`"),
    },
)


@router.get(
    "",
    operation_id="listEvents",
    responses={422: problem_doc("`validation-error` or `invalid-cursor`")},
)
async def list_events(
    member: ApprovedUser, events: Events, cursor: PageCursor = None, limit: PageLimit = 50
) -> EventPage:
    """Upcoming and ongoing events, the soonest first. Cancelled ones are left out."""
    return await events.list_upcoming(is_test=member.is_test, cursor=cursor, limit=limit)


@router.get(
    "/{event_id}", operation_id="getEvent", responses={404: problem_doc("`event-not-found`")}
)
async def get_event(event_id: uuid.UUID, member: ApprovedUser, events: Events) -> EventRead:
    """One event, also after it was cancelled or ended."""
    return await events.get(event_id, is_test=member.is_test)
