"""The location rules of ADR 0005: the grid, the limits of a nearby search, how long an exact
point is revealed, and how long it may exist.

The fixed 500 m grid stands in for exact points.

An exact point is private. What others may see is the centre of its cell: always the same
for a given place, so asking again reveals nothing more. Cells follow the parallels, and
each row has a whole number of them, about 500 m wide at its latitude.
"""

import math
import uuid
from collections.abc import Collection, Iterable
from dataclasses import dataclass
from datetime import timedelta

from app.shared.geo import EARTH_RADIUS_M, GeoPoint

CELL_M = 500

MAX_RADIUS_M = 10_000
# How far from the member's own area the centre of a search may be.
MAX_CENTRE_DISTANCE_M = 2_000
MAX_RESULTS = 50
# How many different people one member may ever be shown per event.
MAX_TARGETS = 60
DISTANCE_STEP_M = 100

# The reveal of a ride with a way back ends this long after the event. Then exact points that
# are left have no more use.
REVEAL_AFTER_EVENT = timedelta(hours=2)
# No exact point of a ride may be older than this, whatever its status.
POINT_HARD_CAP = timedelta(hours=24)

_DEGREE_M = math.pi * EARTH_RADIUS_M / 180
_ROWS = round(180 * _DEGREE_M / CELL_M)
_ROW_HEIGHT = 180 / _ROWS


def area_of(point: GeoPoint) -> GeoPoint:
    """The centre of the cell that contains the point."""
    row = min(int((point.lat + 90) / _ROW_HEIGHT), _ROWS - 1)
    lat = (row + 0.5) * _ROW_HEIGHT - 90
    columns = max(1, round(360 * _DEGREE_M * math.cos(math.radians(lat)) / CELL_M))
    width = 360 / columns
    column = int((point.lng + 180) / width) % columns
    lng = (column + 0.5) * width - 180
    # Six decimals are 11 cm: enough for a centre, and free of float noise.
    return GeoPoint(lat=round(lat, 6), lng=round(lng, 6))


def is_allowed_centre(centre: GeoPoint, own_area: GeoPoint) -> bool:
    """Measured from the member's area, not from their exact point: otherwise somebody with a
    stolen session could find the home by trying where the limit is."""
    return centre.distance_m(own_area) <= MAX_CENTRE_DISTANCE_M


def round_distance(distance_m: float) -> int:
    return round(distance_m / DISTANCE_STEP_M) * DISTANCE_STEP_M


@dataclass(frozen=True, slots=True)
class Candidate:
    """A ride that a search found. The distance is between the centre and an area point."""

    ride_id: uuid.UUID
    owner_id: uuid.UUID
    distance_m: float


def limit_exposure(
    candidates: Iterable[Candidate], seen: Collection[uuid.UUID]
) -> tuple[list[Candidate], set[uuid.UUID]]:
    """The candidates to show, and which of their owners the member had not `seen` before for
    this event. Once `MAX_TARGETS` people were seen, nobody new is shown."""
    shown: list[Candidate] = []
    new: set[uuid.UUID] = set()
    for candidate in candidates:
        if len(shown) == MAX_RESULTS:
            break
        if candidate.owner_id not in seen and candidate.owner_id not in new:
            if len(seen) + len(new) >= MAX_TARGETS:
                continue
            new.add(candidate.owner_id)
        shown.append(candidate)
    return shown, new


def reveal_grace(*, has_way_back: bool) -> timedelta:
    """How long after the event the parties of an accepted booking still see each other's
    contact, and the driver the exact pickup point (EC-T2)."""
    return REVEAL_AFTER_EVENT if has_way_back else timedelta(0)
