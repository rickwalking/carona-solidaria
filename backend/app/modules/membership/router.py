"""Sign-in, session and own-account routes, all of them in the gate's allowlist, and the
member's blocks, which are for approved members."""

import uuid
from http import HTTPStatus
from typing import Any

from fastapi import APIRouter, Depends, Response

from app.core.errors import problem_doc
from app.core.identity import SsoCredentials
from app.core.pagination import PageCursor, PageLimit
from app.core.rate_limit import (
    CLIENT_SESSION_LIMIT,
    DEVICE_RENEWAL_LIMIT,
    MEMBER_MUTATION_LIMIT,
    SIGN_IN_LIMIT,
    limit_session_requests,
    limit_sign_in,
)
from app.core.system.idempotency import IdempotentRoute
from app.modules.membership.deps import (
    Account,
    ApprovedUser,
    CurrentUser,
    Membership,
    Safety,
    guard_mutation,
    limit_mutations,
)
from app.modules.membership.models import ConsentKind
from app.modules.membership.schemas import (
    AccountExport,
    AppleNotificationCreate,
    AppleSsoCreate,
    BlockPage,
    ConsentRead,
    ConsentUpdate,
    MemberRead,
    MemberUpdate,
    NotificationPreferencesRead,
    NotificationPreferencesUpdate,
    OnboardingCreate,
    SessionRead,
    SessionRefresh,
    SsoCreate,
)

UNAUTHENTICATED: dict[int | str, dict[str, Any]] = {401: problem_doc("`not-authenticated`")}

PER_CLIENT = (
    f"{CLIENT_SESSION_LIMIT} requests per minute per client address, shared by refresh,"
    " onboarding and logout"
)
SESSION_LIMITED: dict[int | str, dict[str, Any]] = {
    429: problem_doc(f"`rate-limited`: {PER_CLIENT}")
}
# For every mutation under `/me`.
MUTATION = [Depends(limit_mutations)]
MUTATION_LIMITED: dict[int | str, dict[str, Any]] = {
    429: problem_doc(f"`rate-limited`: {MEMBER_MUTATION_LIMIT} mutations per minute per member")
}


auth = APIRouter(prefix="/auth", tags=["auth"])
me = APIRouter(prefix="/me", tags=["me"], responses=UNAUTHENTICATED)
# Blocking starts from a booking (`POST /bookings/{id}/block`): another member is never an id.
safety = APIRouter(
    tags=["safety"],
    route_class=IdempotentRoute,
    responses={
        **UNAUTHENTICATED,
        403: problem_doc("`member-not-approved` or `consent-required`"),
    },
)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


@auth.post(
    "/sso",
    operation_id="signInWithSso",
    dependencies=[Depends(limit_sign_in), Depends(_no_store)],
    responses={
        429: problem_doc(f"`rate-limited`: {SIGN_IN_LIMIT} requests per minute per client address"),
        401: problem_doc("`invalid-id-token` or `invalid-authorization-code`"),
        503: problem_doc("`provider-unavailable`"),
    },
)
async def sign_in(body: SsoCreate, membership: Membership) -> SessionRead:
    """Sign in with Google or Apple. The first sign-in creates a pending member."""
    code = body.authorization_code if isinstance(body, AppleSsoCreate) else None
    return await membership.sign_in(body.provider, SsoCredentials(body.id_token, body.nonce, code))


@auth.post(
    "/refresh",
    operation_id="refreshSession",
    dependencies=[Depends(limit_session_requests), Depends(_no_store)],
    responses={
        401: problem_doc("`invalid-refresh-token`: sign in again"),
        429: problem_doc(
            f"`rate-limited`: {DEVICE_RENEWAL_LIMIT} renewals per minute per device, or"
            f" {PER_CLIENT}. The refresh token stays valid: retry later"
        ),
    },
)
async def refresh(body: SessionRefresh, membership: Membership) -> SessionRead:
    """Trade the refresh token for a new session. Reusing one revokes its whole family."""
    return await membership.refresh(body.refresh_token)


@auth.post(
    "/logout",
    operation_id="signOut",
    status_code=HTTPStatus.NO_CONTENT,
    dependencies=[Depends(limit_session_requests)],
    responses={**UNAUTHENTICATED, **SESSION_LIMITED},
)
async def sign_out(current: CurrentUser, membership: Membership) -> None:
    """Revoke this device's refresh-token family."""
    await membership.sign_out(current)


@auth.post(
    "/onboarding",
    operation_id="completeOnboarding",
    dependencies=[Depends(limit_session_requests)],
    responses={
        **UNAUTHENTICATED,
        **SESSION_LIMITED,
        409: problem_doc("`already-onboarded` or `deletion-requested`"),
        422: problem_doc(
            "`validation-error`, `age-below-minimum`, `consents-missing` or"
            " `consent-version-outdated`"
        ),
    },
)
async def onboard(
    body: OnboardingCreate, current: CurrentUser, membership: Membership
) -> MemberRead:
    """Complete the registration (18+). The member then waits for a coordinator."""
    return await membership.onboard(current.id, body)


@auth.post(
    "/apple/notifications",
    operation_id="receiveAppleNotification",
    status_code=HTTPStatus.NO_CONTENT,
    responses={
        401: problem_doc("`invalid-apple-notification`: not signed by Apple for this app"),
        503: problem_doc("`provider-unavailable`"),
    },
)
async def receive_apple_notification(body: AppleNotificationCreate, account: Account) -> None:
    """Apple's server calls this when someone changes how they use their Apple Account.

    `consent-revoked` ends the sessions, `account-deleted` starts the account deletion, and
    the email events update the address. The app never calls it.
    """
    await account.on_apple_notification(body.payload)


@me.get("", operation_id="getMe")
async def get_me(current: CurrentUser, membership: Membership) -> MemberRead:
    """The caller's profile, account status and consents."""
    return await membership.get_profile(current.id)


@me.patch(
    "",
    operation_id="updateMe",
    dependencies=MUTATION,
    responses={409: problem_doc("`not-onboarded` or `deletion-requested`")} | MUTATION_LIMITED,
)
async def update_me(body: MemberUpdate, current: CurrentUser, membership: Membership) -> MemberRead:
    """Change the caller's name or phone."""
    return await membership.update_profile(current.id, body)


@me.get("/notification-preferences", operation_id="getMyNotificationPreferences")
async def get_notification_preferences(
    current: CurrentUser, membership: Membership
) -> NotificationPreferencesRead:
    """Which optional notices the caller gets."""
    return await membership.get_notification_preferences(current.id)


@me.patch(
    "/notification-preferences",
    operation_id="updateMyNotificationPreferences",
    dependencies=MUTATION,
    responses=MUTATION_LIMITED,
)
async def update_notification_preferences(
    body: NotificationPreferencesUpdate, current: CurrentUser, membership: Membership
) -> NotificationPreferencesRead:
    """Turn the optional notices on or off."""
    return await membership.update_notification_preferences(current.id, body)


@me.delete(
    "",
    operation_id="deleteMe",
    status_code=HTTPStatus.NO_CONTENT,
    dependencies=MUTATION,
    responses=MUTATION_LIMITED,
)
async def delete_me(current: CurrentUser, account: Account) -> None:
    """Delete the caller's account.

    It is deactivated at once and every session ends. After 30 days all personal data is
    erased; until then the member can sign in again and restore it. Repeating the request
    does not move the date.
    """
    await account.request_deletion(current.id)


@me.post(
    "/restore",
    operation_id="restoreMe",
    dependencies=MUTATION,
    responses={409: problem_doc("`deletion-not-requested` or `restore-window-closed`")}
    | MUTATION_LIMITED,
)
async def restore_me(current: CurrentUser, account: Account) -> MemberRead:
    """Cancel the deletion. The account gets its earlier status back; cancelled rides do not
    come back."""
    return await account.restore(current.id)


@me.get("/export", operation_id="exportMe", dependencies=[Depends(_no_store)])
async def export_me(current: CurrentUser, account: Account) -> AccountExport:
    """Everything the app keeps about the caller, in any account status."""
    return await account.export(current.id)


@me.put(
    "/consents/{kind}",
    operation_id="grantConsent",
    dependencies=MUTATION,
    responses={422: problem_doc("`validation-error` or `consent-version-outdated`")}
    | MUTATION_LIMITED,
)
async def grant_consent(
    kind: ConsentKind, body: ConsentUpdate, current: CurrentUser, membership: Membership
) -> ConsentRead:
    """Accept the current version of one consent. It never reactivates an account."""
    return await membership.grant_consent(current.id, kind, body.version)


@me.delete(
    "/consents/{kind}",
    operation_id="withdrawConsent",
    status_code=HTTPStatus.NO_CONTENT,
    dependencies=MUTATION,
    responses=MUTATION_LIMITED,
)
async def withdraw_consent(kind: ConsentKind, current: CurrentUser, membership: Membership) -> None:
    """Withdraw one consent.

    `church_membership` suspends an approved account and ends its sessions. Without
    another required kind, member routes answer `consent-required`.
    """
    await membership.withdraw_consent(current.id, kind)


@safety.get(
    "/me/blocks",
    operation_id="listMyBlocks",
    responses={422: problem_doc("`validation-error` or `invalid-cursor`")},
)
async def list_my_blocks(
    member: ApprovedUser, safety_service: Safety, cursor: PageCursor = None, limit: PageLimit = 50
) -> BlockPage:
    """The members that the caller blocked, newest first. Only the caller's own blocks."""
    return await safety_service.blocks(member.id, cursor, limit)


@safety.delete(
    "/members/{member_id}/block",
    operation_id="unblockMember",
    status_code=HTTPStatus.NO_CONTENT,
    dependencies=[Depends(guard_mutation)],
    responses={
        422: problem_doc(
            "`validation-error`, `invalid-idempotency-key` or `idempotency-key-reused`"
        ),
        429: problem_doc("`rate-limited`"),
        503: problem_doc("`request-in-progress`: repeat it, with the same key"),
    },
)
async def unblock_member(
    member_id: uuid.UUID, member: ApprovedUser, safety_service: Safety
) -> None:
    """Lift one of the caller's blocks, with the id from `GET /me/blocks`. The answer is the
    same when there was no such block."""
    await safety_service.unblock(member.id, member_id)
