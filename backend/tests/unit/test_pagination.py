import base64
from datetime import UTC, datetime

import pytest

from app.core.pagination import Cursor, InvalidCursorError
from app.shared.ids import new_id


def test_round_trip_keeps_microseconds() -> None:
    cursor = Cursor(datetime(2027, 3, 1, 12, 30, 5, 123456, UTC), new_id())
    assert Cursor.decode(cursor.encode()) == cursor


@pytest.mark.parametrize(
    "value",
    [
        "",
        "x",
        "é",
        base64.urlsafe_b64encode(b"\xff\xfe").decode(),
        base64.urlsafe_b64encode(b"2027-03-01T12:00:00+00:00|no-uuid").decode(),
        base64.urlsafe_b64encode(f"yesterday|{new_id()}".encode()).decode(),
        base64.urlsafe_b64encode(f"2027-03-01T12:00:00|{new_id()}".encode()).decode(),
        # Out of range once in UTC.
        base64.urlsafe_b64encode(f"0001-01-01T00:00:00+10:00|{new_id()}".encode()).decode(),
        base64.urlsafe_b64encode(f"9999-12-31T23:59:59-10:00|{new_id()}".encode()).decode(),
    ],
)
def test_anything_else_is_refused(value: str) -> None:
    with pytest.raises(InvalidCursorError):
        Cursor.decode(value)
