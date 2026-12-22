"""When people are reminded of a ride (CS-012). Times are Sao Paulo's."""

from datetime import datetime, timedelta

import pytest

from app.modules.notifications.models import REMINDER_HORIZON, is_quiet, reminder_at
from app.shared.clock import LOCAL_TIME


def local(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2027, 1, day, hour, minute, tzinfo=LOCAL_TIME)


@pytest.mark.parametrize(
    ("departure", "expected"),
    [
        (local(10, 18), local(10, 16)),
        # The first and the last moments of the day.
        (local(10, 9), local(10, 7)),
        (local(10, 23, 55), local(10, 21, 55)),
        # Two hours before is in the night: the evening before it.
        (local(10, 8, 59), local(9, 21)),
        (local(10, 8, 15), local(9, 21)),
        (local(10, 2), local(9, 21)),
        (local(10, 0), local(9, 21)),
        (local(11, 0, 30), local(10, 21)),
        # So close to the night that a late worker would miss it: a little earlier.
        (local(10, 23, 59), local(10, 21, 55)),
    ],
)
def test_reminder_time(departure: datetime, expected: datetime) -> None:
    assert reminder_at(departure) == expected


def test_no_reminder_is_due_at_night_or_beyond_the_horizon() -> None:
    for minutes in range(0, 48 * 60, 7):
        departure = local(10, 0) + timedelta(minutes=minutes)
        at = reminder_at(departure)
        assert not is_quiet(at)
        assert timedelta(hours=2) <= departure - at <= REMINDER_HORIZON
