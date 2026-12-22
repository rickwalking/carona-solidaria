"""Builds the events service on the request's session."""

from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.modules.events.repository import EventsRepository
from app.modules.events.service import EventCatalog, EventsService
from app.modules.membership.deps import Membership


async def get_events_service(
    request: Request, session: Annotated[AsyncSession, Depends(get_session)], membership: Membership
) -> EventsService:
    return EventsService(EventsRepository(session), membership, request.app.state.auth.clock)


async def get_event_catalog(
    request: Request, session: Annotated[AsyncSession, Depends(get_session)]
) -> EventCatalog:
    return EventCatalog.on(session, request.app.state.auth.clock)


Events = Annotated[EventsService, Depends(get_events_service)]
Catalog = Annotated[EventCatalog, Depends(get_event_catalog)]
