"""`GeoPoint` value object and its `geography(Point, 4326)` column type."""

import math
import struct
from dataclasses import dataclass
from typing import Any

from geoalchemy2 import Geography, WKBElement, WKTElement
from sqlalchemy.engine import Dialect
from sqlalchemy.types import TypeDecorator

WGS84 = 4326
EARTH_RADIUS_M = 6_371_008.8
_EWKB_POINT = 1
_EWKB_SRID_FLAG = 0x20000000


@dataclass(frozen=True, slots=True)
class GeoPoint:
    """A WGS 84 position. Exact points are private data (ADR 0005)."""

    lat: float
    lng: float

    def __post_init__(self) -> None:
        # The messages never include the values: they could end up in a log.
        if not (math.isfinite(self.lat) and -90 <= self.lat <= 90):
            raise ValueError("latitude out of range")
        if not (math.isfinite(self.lng) and -180 <= self.lng <= 180):
            raise ValueError("longitude out of range")

    def __repr__(self) -> str:
        return "GeoPoint(<redacted>)"

    def distance_m(self, other: GeoPoint) -> float:
        """Great-circle distance, within 0.6% of PostGIS. For limits, not for ordering."""
        lat, other_lat = math.radians(self.lat), math.radians(other.lat)
        half_lng = math.radians(other.lng - self.lng) / 2
        h = (
            math.sin((other_lat - lat) / 2) ** 2
            + math.cos(lat) * math.cos(other_lat) * math.sin(half_lng) ** 2
        )
        return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(min(1.0, h)))


def _from_ewkb(data: bytes) -> GeoPoint:
    order = "<" if data[0] == 1 else ">"
    (kind,) = struct.unpack_from(f"{order}I", data, 1)
    if kind & 0xFF != _EWKB_POINT:
        raise ValueError("not a point geometry")
    offset = 9 if kind & _EWKB_SRID_FLAG else 5
    lng, lat = struct.unpack_from(f"{order}dd", data, offset)
    return GeoPoint(lat=lat, lng=lng)


class GeoPointType(TypeDecorator[GeoPoint]):
    """Maps `GeoPoint` to PostGIS while spatial functions keep working on the column.

    It creates no index: declare one, `Index(None, "position", postgresql_using="gist")`,
    so that Alembic sees it like any other. A point passed to a function needs its type:
    `literal(point, GeoPointType())`.
    """

    impl = Geography(geometry_type="POINT", srid=WGS84, spatial_index=False)
    cache_ok = True

    def process_bind_param(self, value: GeoPoint | None, dialect: Dialect) -> Any:
        if value is None:
            return None
        return WKTElement(f"POINT({value.lng!r} {value.lat!r})", srid=WGS84)

    def process_result_value(self, value: Any, dialect: Dialect) -> GeoPoint | None:
        if value is None:
            return None
        data = value.data if isinstance(value, WKBElement) else value
        return _from_ewkb(bytes.fromhex(data) if isinstance(data, str) else bytes(data))
