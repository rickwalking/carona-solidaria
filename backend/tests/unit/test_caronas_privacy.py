"""The grid, the limits of a search and the reveal window (ADR 0005)."""

import random
import uuid
from datetime import timedelta

import pytest

from app.modules.caronas.privacy import (
    MAX_RESULTS,
    MAX_TARGETS,
    Candidate,
    area_of,
    is_allowed_centre,
    limit_exposure,
    reveal_grace,
    round_distance,
)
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


# --- nearby search --------------------------------------------------------------------------


def test_centre_is_measured_from_the_area() -> None:
    area = area_of(GeoPoint(-10.5, -50.25))
    metre = 1 / 111_195
    assert is_allowed_centre(area, area)
    assert is_allowed_centre(GeoPoint(area.lat + 1_999 * metre, area.lng), area)
    assert not is_allowed_centre(GeoPoint(area.lat + 2_001 * metre, area.lng), area)


def test_distances_are_rounded() -> None:
    assert [round_distance(d) for d in (0, 49.9, 50.1, 149, 151, 9_999)] == [
        0,
        0,
        100,
        100,
        200,
        10_000,
    ]


def ride(owner: uuid.UUID) -> Candidate:
    return Candidate(uuid.uuid7(), owner, 0.0)


def people(count: int) -> list[uuid.UUID]:
    return [uuid.uuid7() for _ in range(count)]


def test_results_are_limited_and_the_rest_is_not_counted_as_seen() -> None:
    found = [ride(owner) for owner in people(MAX_RESULTS + 5)]
    shown, new = limit_exposure(found, set())
    assert shown == found[:MAX_RESULTS]
    assert new == {candidate.owner_id for candidate in shown}


def test_one_person_with_two_rides_counts_once() -> None:
    (owner,) = people(1)
    found = [ride(owner), ride(owner)]
    assert limit_exposure(found, set()) == (found, {owner})
    assert limit_exposure(found, {owner}) == (found, set())


def test_only_people_already_seen_are_shown_above_the_cap() -> None:
    seen = people(MAX_TARGETS - 1)
    first, second = people(2)
    known, one, other = ride(seen[0]), ride(first), ride(second)
    assert limit_exposure([one, other, known, one], set(seen)) == ([one, known, one], {first})
    assert limit_exposure([other, known, one], {*seen, first}) == ([known, one], set())


# --- reveal ---------------------------------------------------------------------------------


def test_reveal_lasts_longer_with_a_way_back() -> None:
    assert reveal_grace(has_way_back=False) == timedelta(0)
    assert reveal_grace(has_way_back=True) == timedelta(hours=2)
