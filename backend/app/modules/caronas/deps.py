"""Builds the caronas service on the request's session."""

from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.modules.caronas.repository import CaronasRepository
from app.modules.caronas.service import CaronasService
from app.modules.events.deps import Catalog, Events
from app.modules.membership.deps import Directory, Safety


async def get_caronas_service(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    events: Events,
    catalog: Catalog,
    members: Directory,
    safety: Safety,
) -> CaronasService:
    state = request.app.state
    return CaronasService(
        CaronasRepository(session),
        events,
        catalog,
        members,
        safety,
        state.auth.clock,
        max_pickup_distance_m=state.settings.max_pickup_distance_km * 1000,
    )


Caronas = Annotated[CaronasService, Depends(get_caronas_service)]
