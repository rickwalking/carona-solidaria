"""Builds the notifications service on the request's session."""

from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.modules.membership.deps import Directory
from app.modules.notifications.service import NotificationsService


async def get_notifications_service(
    request: Request, session: Annotated[AsyncSession, Depends(get_session)], members: Directory
) -> NotificationsService:
    return NotificationsService(session, members, request.app.state.auth.clock)


Notifications = Annotated[NotificationsService, Depends(get_notifications_service)]
