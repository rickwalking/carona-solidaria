"""Who is calling, and the approval gate (ADR 0004). Other contexts import these."""

from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.security import get_bearer_token
from app.core.system.idempotency import reserve_key
from app.modules.membership.models import ConsentRequiredError, MemberStatus
from app.modules.membership.repository import MembershipRepository
from app.modules.membership.service import (
    AccountService,
    ConsoleService,
    CurrentMember,
    MemberDirectory,
    MemberNotApprovedError,
    MembershipService,
    SafetyService,
)


async def get_membership_service(
    request: Request, session: Annotated[AsyncSession, Depends(get_session)]
) -> MembershipService:
    state = request.app.state
    return MembershipService(
        MembershipRepository(session), state.auth, state.settings.consent_versions
    )


Membership = Annotated[MembershipService, Depends(get_membership_service)]


async def get_member_directory(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> MemberDirectory:
    return MemberDirectory.on(session)


Directory = Annotated[MemberDirectory, Depends(get_member_directory)]


async def get_safety_service(
    request: Request, session: Annotated[AsyncSession, Depends(get_session)]
) -> SafetyService:
    return SafetyService.on(session, request.app.state.auth.clock)


Safety = Annotated[SafetyService, Depends(get_safety_service)]


async def get_account_service(
    request: Request, session: Annotated[AsyncSession, Depends(get_session)]
) -> AccountService:
    state = request.app.state
    return AccountService(session, state.auth, state.settings.consent_versions, state.personal_data)


Account = Annotated[AccountService, Depends(get_account_service)]


def get_console_service(request: Request, session: AsyncSession) -> ConsoleService:
    """For the admin console, which is not made of FastAPI routes."""
    state = request.app.state
    return ConsoleService(session, state.auth, state.settings.consent_versions, state.personal_data)


async def get_current_user(
    token: Annotated[str, Depends(get_bearer_token)], membership: Membership
) -> CurrentMember:
    """The signed-in member, whatever their status."""
    return await membership.authenticate(token)


CurrentUser = Annotated[CurrentMember, Depends(get_current_user)]


async def get_approved_user(member: CurrentUser) -> CurrentMember:
    """The gate. Mandatory on every member route (CLAUDE.md rule 2)."""
    if member.status is not MemberStatus.APPROVED:
        raise MemberNotApprovedError
    if not member.has_required_consents:
        raise ConsentRequiredError
    return member


ApprovedUser = Annotated[CurrentMember, Depends(get_approved_user)]


async def limit_mutations(request: Request, member: CurrentUser) -> None:
    """60 mutations per minute per member, whatever their status."""
    request.app.state.auth.limits.mutation.check(str(member.id))


async def guard_mutation(
    request: Request,
    member: ApprovedUser,
    session: Annotated[AsyncSession, Depends(get_session)],
    _limit: Annotated[None, Depends(limit_mutations)],
) -> None:
    """Mandatory on every member mutation, on a router with `route_class=IdempotentRoute`:
    the approval gate, then the rate limit, then the `Idempotency-Key`."""
    await reserve_key(request, session, member.id)
