"""A context that keeps exact points about members, until the real ones arrive (CS-008)."""

import uuid
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.modules.membership.service import PersonalData

# The migration role runs this; the tests of one transaction get a temporary equivalent.
CREATE = """
CREATE TABLE planted_rides (
  member_id uuid NOT NULL REFERENCES users (id), active bool NOT NULL,
  position geography(Point, 4326)
)
"""


async def create_rides(connection: AsyncConnection) -> None:
    await connection.execute(text(CREATE))
    await connection.execute(text("GRANT SELECT, INSERT, UPDATE ON planted_rides TO carona_app"))


async def add_ride(session: AsyncSession, member_id: uuid.UUID, lat: float, lng: float) -> None:
    await session.execute(
        text(
            "INSERT INTO planted_rides VALUES"
            " (:id, true, ST_SetSRID(ST_MakePoint(:lng, :lat), 4326))"
        ),
        {"id": member_id, "lat": lat, "lng": lng},
    )


async def _cancel(session: AsyncSession, member_id: uuid.UUID) -> None:
    await session.execute(
        text("UPDATE planted_rides SET active = false WHERE member_id = :id"), {"id": member_id}
    )


async def _purge(session: AsyncSession, member_id: uuid.UUID) -> None:
    await session.execute(
        text("UPDATE planted_rides SET position = NULL, active = false WHERE member_id = :id"),
        {"id": member_id},
    )


async def _export(session: AsyncSession, member_id: uuid.UUID) -> dict[str, Any]:
    rows = await session.execute(
        text(
            "SELECT active, ST_Y(position::geometry) AS lat, ST_X(position::geometry) AS lng"
            " FROM planted_rides WHERE member_id = :id"
        ),
        {"id": member_id},
    )
    return {"rides": [dict(row._mapping) for row in rows]}


RIDES = PersonalData(name="rides", export=_export, purge=_purge, on_deletion_requested=_cancel)


class RecordingHolder:
    """Remembers its calls and can be told to fail. Needs no table."""

    def __init__(self, name: str = "recorder") -> None:
        self.calls: list[tuple[str, uuid.UUID]] = []
        self.failing: set[str] = set()
        self.has_report = False
        self.data = PersonalData(
            name=name,
            export=self._export,
            purge=self._purge,
            on_deletion_requested=self._cancel,
            must_recognize=self._must_recognize,
        )

    def _call(self, what: str, member_id: uuid.UUID) -> None:
        self.calls.append((what, member_id))
        if what in self.failing:
            raise RuntimeError("+5511912345678 must not be recorded")

    async def _export(self, session: AsyncSession, member_id: uuid.UUID) -> dict[str, Any]:
        self._call("export", member_id)
        return {"kept": 1}

    async def _purge(self, session: AsyncSession, member_id: uuid.UUID) -> None:
        self._call("purge", member_id)

    async def _cancel(self, session: AsyncSession, member_id: uuid.UUID) -> None:
        self._call("cancel", member_id)

    async def _must_recognize(self, session: AsyncSession, member_id: uuid.UUID) -> bool:
        return self.has_report
