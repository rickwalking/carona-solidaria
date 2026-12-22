"""The caller's devices and inbox.

Devices are open to any signed-in member, because somebody who waits for approval gets pushes
too. The inbox is for approved members.
"""

from http import HTTPStatus
from typing import Any

from fastapi import APIRouter, Depends

from app.core.errors import problem_doc
from app.core.pagination import PageCursor, PageLimit
from app.core.rate_limit import MEMBER_MUTATION_LIMIT
from app.core.system.idempotency import IdempotentRoute
from app.modules.membership.deps import (
    ApprovedUser,
    CurrentUser,
    guard_mutation,
    limit_mutations,
)
from app.modules.notifications.deps import Notifications
from app.modules.notifications.schemas import (
    DeviceCreate,
    DeviceRemoval,
    InboxPage,
    InboxRead,
    InboxUnread,
)

LIMITED: dict[int | str, dict[str, Any]] = {
    429: problem_doc(f"`rate-limited`: {MEMBER_MUTATION_LIMIT} mutations per minute per member")
}
devices = APIRouter(
    prefix="/me/devices",
    tags=["notifications"],
    responses={401: problem_doc("`not-authenticated`"), **LIMITED},
    dependencies=[Depends(limit_mutations)],
)
inbox = APIRouter(
    prefix="/me/inbox",
    tags=["notifications"],
    route_class=IdempotentRoute,
    responses={
        401: problem_doc("`not-authenticated`"),
        403: problem_doc("`member-not-approved` or `consent-required`"),
    },
)


@devices.post("", operation_id="registerDevice", status_code=HTTPStatus.NO_CONTENT)
async def register_device(
    body: DeviceCreate, current: CurrentUser, notifications: Notifications
) -> None:
    """Send pushes for the caller to this device. A token that somebody else used before on
    the same phone moves to the caller. Repeating it is harmless."""
    await notifications.register_device(current.id, body)


@devices.delete("", operation_id="unregisterDevice", status_code=HTTPStatus.NO_CONTENT)
async def unregister_device(
    body: DeviceRemoval, current: CurrentUser, notifications: Notifications
) -> None:
    """Stop the pushes to this device. Call it before signing out."""
    await notifications.unregister_device(current.id, body.expo_push_token)


@inbox.get(
    "",
    operation_id="getInbox",
    responses={422: problem_doc("`validation-error` or `invalid-cursor`")},
)
async def get_inbox(
    member: ApprovedUser,
    notifications: Notifications,
    cursor: PageCursor = None,
    limit: PageLimit = 50,
) -> InboxPage:
    """The caller's notices of the last 90 days, the newest first."""
    return await notifications.get_inbox(member.id, cursor=cursor, limit=limit)


@inbox.post(
    "/read",
    operation_id="markInboxRead",
    dependencies=[Depends(guard_mutation)],
    responses={
        422: problem_doc(
            "`validation-error`, `invalid-idempotency-key` or `idempotency-key-reused`"
        ),
        **LIMITED,
        503: problem_doc("`request-in-progress`: repeat it, with the same key"),
    },
)
async def mark_inbox_read(
    body: InboxRead, member: ApprovedUser, notifications: Notifications
) -> InboxUnread:
    """Mark some items, or all of them, as read. Unknown ids are ignored."""
    return await notifications.mark_read(member.id, body)
