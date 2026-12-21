import dataclasses
import struct
from datetime import UTC

import pytest

from app.shared.clock import Clock, SystemClock
from app.shared.geo import GeoPoint, _from_ewkb
from app.shared.ids import new_id


def test_ids_are_ordered_uuid7() -> None:
    ids = [new_id() for _ in range(50)]
    assert {i.version for i in ids} == {7}
    assert ids == sorted(ids)


def test_system_clock_is_utc() -> None:
    clock: Clock = SystemClock()
    assert clock.now().tzinfo is UTC


def test_geo_point_is_an_immutable_value() -> None:
    point = GeoPoint(lat=-23.5, lng=-46.6)
    assert point == GeoPoint(lat=-23.5, lng=-46.6)
    with pytest.raises(dataclasses.FrozenInstanceError):
        point.lat = 0  # type: ignore[misc]  # the assignment is what the test checks (CS-002)


def test_geo_point_never_prints_its_coordinates() -> None:
    assert "23" not in f"{GeoPoint(lat=-23.5, lng=-46.6)!r} {GeoPoint(lat=-23.5, lng=-46.6)}"


@pytest.mark.parametrize(
    ("lat", "lng"),
    [(90.1, 0), (-90.1, 0), (0, 180.1), (0, -180.1), (float("nan"), 0), (0, float("inf"))],
)
def test_geo_point_rejects_invalid_coordinates(lat: float, lng: float) -> None:
    with pytest.raises(ValueError, match="out of range") as error:
        GeoPoint(lat=lat, lng=lng)
    assert "." not in str(error.value)


@pytest.mark.parametrize("order", ["<", ">"])
@pytest.mark.parametrize("srid", [True, False])
def test_ewkb_points(order: str, srid: bool) -> None:
    header = struct.pack(f"{order}BI", order == "<", 1 | (0x20000000 if srid else 0))
    body = struct.pack(f"{order}I", 4326) if srid else b""
    point = _from_ewkb(header + body + struct.pack(f"{order}dd", -46.6, -23.5))
    assert point == GeoPoint(lat=-23.5, lng=-46.6)


def test_ewkb_rejects_other_geometries() -> None:
    with pytest.raises(ValueError, match="not a point"):
        _from_ewkb(struct.pack("<BI", 1, 2))
