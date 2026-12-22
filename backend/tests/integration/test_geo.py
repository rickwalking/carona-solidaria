"""`GeoPointType` against real PostGIS: DDL, round trip and spatial functions."""

import uuid

import pytest
from sqlalchemy import Index, MetaData, func, insert, literal, select, text
from sqlalchemy.ext.asyncio import AsyncConnection
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.shared.geo import GeoPoint, GeoPointType
from app.shared.orm import Base, UUIDPrimaryKey


class _LocalBase(DeclarativeBase):
    """Its own metadata, so the test table never reaches `Base.metadata`."""

    metadata = MetaData(naming_convention=Base.metadata.naming_convention)


class Place(UUIDPrimaryKey, _LocalBase):
    __tablename__ = "planted_places"
    __table_args__ = (Index(None, "position", postgresql_using="gist"),)

    position: Mapped[GeoPoint | None] = mapped_column(GeoPointType())


NEAR = GeoPoint(lat=-23.5505, lng=-46.6333)
FAR = GeoPoint(lat=-22.9068, lng=-43.1729)


async def test_distance_is_close_to_the_one_of_postgis(owner: AsyncConnection) -> None:
    points = (NEAR, FAR, GeoPoint(lat=-23.6, lng=-46.6333), GeoPoint(lat=2.8, lng=-60.7))
    for one in points:
        for other in points:
            distance = func.ST_Distance(
                literal(one, GeoPointType()), literal(other, GeoPointType())
            )
            exact = await owner.scalar(select(distance))
            assert one.distance_m(other) == pytest.approx(exact, rel=0.006)


async def test_geo_point_column(owner: AsyncConnection) -> None:
    await owner.run_sync(_LocalBase.metadata.create_all)
    definition = await owner.scalar(
        text(
            "SELECT format_type(atttypid, atttypmod) FROM pg_attribute "
            "WHERE attrelid = 'planted_places'::regclass AND attname = 'position'"
        )
    )
    assert definition == "geography(Point,4326)"
    index = await owner.scalar(
        text("SELECT indexdef FROM pg_indexes WHERE indexdef LIKE '%planted_places USING gist%'")
    )
    assert index is not None

    await owner.execute(insert(Place), [{"position": FAR}, {"position": NEAR}, {"position": None}])
    rows = (await owner.execute(select(Place.id, Place.position))).all()
    assert {row.position for row in rows} == {NEAR, FAR, None}
    assert all(isinstance(row.id, uuid.UUID) and row.id.version == 7 for row in rows)

    near = literal(NEAR, GeoPointType())
    nearby = await owner.execute(
        select(Place.position).where(func.ST_DWithin(Place.position, near, 10_000))
    )
    assert nearby.scalars().all() == [NEAR]
    furthest = await owner.scalar(select(func.max(func.ST_Distance(Place.position, near))))
    assert furthest is not None
    assert 350_000 < float(furthest) < 370_000
