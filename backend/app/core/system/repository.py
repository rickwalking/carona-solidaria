"""Readiness queries."""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


class SystemRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def queue_names(self) -> set[str]:
        result = await self._session.execute(text("SELECT queue_name FROM pgmq.list_queues()"))
        return set(result.scalars())
