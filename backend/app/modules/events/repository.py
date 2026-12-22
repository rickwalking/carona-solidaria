"""Church event queries."""

import uuid
from collections.abc import Collection, Iterable, Sequence
from datetime import datetime

from sqlalchemy import and_, not_, select, tuple_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.pagination import Cursor
from app.modules.events.models import ChurchEvent
from app.shared.events import Message, publish


class EventsRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def commit(self) -> None:
        await self._session.commit()

    async def publish(self, messages: Iterable[Message]) -> None:
        await publish(self._session, messages)

    def add(self, event: ChurchEvent) -> None:
        self._session.add(event)

    async def find(self, event_id: uuid.UUID, *, is_test: bool) -> ChurchEvent | None:
        return await self._session.scalar(
            select(ChurchEvent).where(ChurchEvent.id == event_id, ChurchEvent.is_test == is_test)
        )

    async def list_upcoming(
        self, *, is_test: bool, now: datetime, after: Cursor | None, limit: int
    ) -> Sequence[ChurchEvent]:
        """Active events that have not ended, by start time."""
        position = tuple_(ChurchEvent.starts_at, ChurchEvent.id)
        query = select(ChurchEvent).where(
            ChurchEvent.is_test == is_test, ChurchEvent.is_active, ChurchEvent.ends_at > now
        )
        if after is not None:
            query = query.where(position > (after.at, after.id))
        result = await self._session.scalars(
            query.order_by(ChurchEvent.starts_at, ChurchEvent.id).limit(limit)
        )
        return result.all()

    async def list_managed(
        self, cohorts: Collection[bool], after: Cursor | None, limit: int
    ) -> Sequence[ChurchEvent]:
        """Every event, also cancelled and past ones, the latest first."""
        query = select(ChurchEvent).where(ChurchEvent.is_test.in_(cohorts))
        if after is not None:
            position = tuple_(ChurchEvent.starts_at, ChurchEvent.id)
            query = query.where(position < (after.at, after.id))
        result = await self._session.scalars(
            query.order_by(ChurchEvent.starts_at.desc(), ChurchEvent.id.desc()).limit(limit)
        )
        return result.all()

    async def created_by(self, member_id: uuid.UUID) -> Sequence[ChurchEvent]:
        result = await self._session.scalars(
            select(ChurchEvent)
            .where(ChurchEvent.created_by == member_id)
            .order_by(ChurchEvent.starts_at, ChurchEvent.id)
        )
        return result.all()

    async def change_cohort(self, event: ChurchEvent, *, is_test: bool) -> bool:
        """False if rides point at the event: their foreign keys include `is_test`."""
        try:
            async with self._session.begin_nested():
                event.is_test = is_test
                await self._session.flush()
        except IntegrityError:
            return False
        return True

    async def list_among(
        self,
        event_ids: Collection[uuid.UUID],
        *,
        upcoming: bool,
        now: datetime,
        since: datetime,
        after: Cursor | None,
        limit: int,
    ) -> Sequence[ChurchEvent]:
        """Of these events: the active ones that have not ended, the soonest first; or the
        others that ended after `since`, the latest first."""
        position = tuple_(ChurchEvent.starts_at, ChurchEvent.id)
        is_upcoming = and_(ChurchEvent.is_active, ChurchEvent.ends_at > now)
        query = select(ChurchEvent).where(ChurchEvent.id.in_(event_ids))
        if upcoming:
            query = query.where(is_upcoming).order_by(ChurchEvent.starts_at, ChurchEvent.id)
        else:
            query = query.where(not_(is_upcoming), ChurchEvent.ends_at > since)
            query = query.order_by(ChurchEvent.starts_at.desc(), ChurchEvent.id.desc())
        if after is not None:
            place = (after.at, after.id)
            query = query.where(position > place if upcoming else position < place)
        return (await self._session.scalars(query.limit(limit))).all()

    async def list_unfinished(
        self, event_ids: Collection[uuid.UUID], now: datetime
    ) -> Sequence[uuid.UUID]:
        result = await self._session.scalars(
            select(ChurchEvent.id).where(ChurchEvent.id.in_(event_ids), ChurchEvent.ends_at > now)
        )
        return result.all()

    async def share(self, event_id: uuid.UUID, *, is_test: bool) -> ChurchEvent | None:
        """The event as of a `FOR SHARE` lock: it cannot be changed or cancelled until this
        transaction ends (plan section 4, "Guard atomicity")."""
        return await self._session.scalar(
            select(ChurchEvent)
            .where(ChurchEvent.id == event_id, ChurchEvent.is_test == is_test)
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )

    async def lock(self, event_id: uuid.UUID) -> ChurchEvent | None:
        """The event as of a `FOR NO KEY UPDATE` lock: it waits for the guards that hold
        `share`, but not for foreign-key checks."""
        return await self._session.get(
            ChurchEvent, event_id, populate_existing=True, with_for_update={"key_share": True}
        )
