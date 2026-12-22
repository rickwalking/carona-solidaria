"""The 500 m grid (ADR 0005)."""

import random

import pytest

from app.modules.caronas.privacy import area_of
from app.shared.geo import GeoPoint

RANDOM = random.Random(8)  # noqa: S311 -- reproducible test points (CS-008)
POINTS = [GeoPoint(RANDOM.uniform(-34, 6), RANDOM.uniform(-74, -34)) for _ in range(2000)]
# Half the diagonal of a cell, plus rounding.
FARTHEST_M = 360


def test_area_is_near_the_point() -> None:
    assert max(point.distance_m(area_of(point)) for point in POINTS) < FARTHEST_M


def test_area_of_an_area_is_itself() -> None:
    assert all(area_of(area_of(point)) == area_of(point) for point in POINTS)


def test_a_whole_cell_gives_one_point() -> None:
    """Asking again from a slightly different place must not narrow it down."""
    centre = area_of(GeoPoint(-10.5, -50.25))
    metre = 1 / 111_195
    inside = [
        GeoPoint(centre.lat + north * metre, centre.lng + east * metre)
        for north in range(-240, 241, 40)
        for east in range(-240, 241, 40)
    ]
    assert {area_of(point) for point in inside} == {centre}


def test_neighbour_cells_are_500_m_apart() -> None:
    centre = area_of(GeoPoint(-10.5, -50.25))
    east = area_of(GeoPoint(centre.lat, centre.lng + 0.0046))
    assert centre.distance_m(east) == pytest.approx(500, abs=5)
    # Rows are not aligned with each other, so only the latitude tells.
    north = area_of(GeoPoint(centre.lat + 0.0045, centre.lng))
    assert (north.lat - centre.lat) * 111_195 == pytest.approx(500, abs=5)


@pytest.mark.parametrize("lat", [-90, 0, 90])
@pytest.mark.parametrize("lng", [-180, 0, 180])
def test_edges_of_the_world(lat: float, lng: float) -> None:
    assert GeoPoint(lat, lng).distance_m(area_of(GeoPoint(lat, lng))) < FARTHEST_M
