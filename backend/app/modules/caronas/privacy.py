"""The fixed 500 m grid that stands in for exact points (ADR 0005).

An exact point is private. What others may see is the centre of its cell: always the same
for a given place, so asking again reveals nothing more. Cells follow the parallels, and
each row has a whole number of them, about 500 m wide at its latitude.
"""

import math

from app.shared.geo import EARTH_RADIUS_M, GeoPoint

CELL_M = 500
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
