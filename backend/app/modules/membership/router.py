"""Sign-in, session and own-account routes. All of them are in the gate's allowlist."""

from http import HTTPStatus
from typing import Any

from fastapi import APIRouter, Depends, Response

from app.core.errors import problem_doc
from app.core.identity import SsoCredentials
from app.core.rate_limit import (
    CLIENT_SESSION_LIMIT,
    DEVICE_RENEWAL_LIMIT,
    SIGN_IN_LIMIT,
    limit_session_requests,
    limit_sign_in,
)
from app.modules.membership.deps import CurrentUser, Membership
from app.modules.membership.models import ConsentKind
from app.modules.membership.schemas import (
    AppleSsoCreate,
    ConsentRead,
    ConsentUpdate,
    MemberRead,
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

auth = APIRouter(prefix="/auth", tags=["auth"])
me = APIRouter(prefix="/me", tags=["me"], responses=UNAUTHENTICATED)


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
        409: problem_doc("`already-onboarded`"),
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


@me.get("", operation_id="getMe")
async def get_me(current: CurrentUser, membership: Membership) -> MemberRead:
    """The caller's profile, account status and consents."""
    return await membership.get_profile(current.id)


@me.put(
    "/consents/{kind}",
    operation_id="grantConsent",
    responses={422: problem_doc("`validation-error` or `consent-version-outdated`")},
)
async def grant_consent(
    kind: ConsentKind, body: ConsentUpdate, current: CurrentUser, membership: Membership
) -> ConsentRead:
    """Accept the current version of one consent. It never reactivates an account."""
    return await membership.grant_consent(current.id, kind, body.version)


@me.delete("/consents/{kind}", operation_id="withdrawConsent", status_code=HTTPStatus.NO_CONTENT)
async def withdraw_consent(kind: ConsentKind, current: CurrentUser, membership: Membership) -> None:
    """Withdraw one consent.

    `church_membership` suspends an approved account and ends its sessions. Without
    another required kind, member routes answer `consent-required`.
    """
    await membership.withdraw_consent(current.id, kind)
