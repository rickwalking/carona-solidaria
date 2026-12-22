"""When people are reminded of a ride (CS-012). Times are Sao Paulo's."""

from datetime import datetime, timedelta

import pytest

from app.core.push import TTL
from app.modules.notifications.models import (
    REMINDER_HORIZON,
    REMINDER_STEPS,
    REMINDERS,
    Notice,
    NoticeKind,
    due_reminder,
    is_quiet,
    reminder_times,
)
from app.modules.notifications.service import write_push
from app.shared.clock import LOCAL_TIME
from app.shared.ids import new_id

MINUTE = timedelta(minutes=1)


def local(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2027, 1, day, hour, minute, tzinfo=LOCAL_TIME)


@pytest.mark.parametrize(
    ("departure", "expected"),
    [
        (local(10, 18), [local(10, 16), local(10, 17), local(10, 17, 30)]),
        # What falls in the night is left out.
        (local(10, 9), [local(10, 7), local(10, 8), local(10, 8, 30)]),
        (local(10, 8, 59), [local(10, 7, 59), local(10, 8, 29)]),
        (local(10, 7, 30), [local(10, 7)]),
        # So close to the night that a late worker would miss it: a little earlier.
        (local(10, 23, 59), [local(10, 21, 55)]),
        (local(10, 23, 55), [local(10, 21, 55)]),
        (local(10, 23), [local(10, 21)]),
        (local(10, 22, 20), [local(10, 20, 20), local(10, 21, 20), local(10, 21, 50)]),
        # Nothing is left: the evening before it.
        (local(10, 7, 29), [local(9, 21)]),
        (local(10, 2), [local(9, 21)]),
        (local(10, 0), [local(9, 21)]),
        (local(11, 0, 30), [local(10, 21)]),
    ],
)
def test_reminder_times(departure: datetime, expected: list[datetime]) -> None:
    assert reminder_times(departure) == expected


def test_every_ride_has_a_reminder_by_day_and_within_the_horizon() -> None:
    for minutes in range(0, 48 * 60, 7):
        departure = local(10, 0) + minutes * MINUTE
        times = reminder_times(departure)
        assert times
        for at in times:
            assert not is_quiet(at)
            assert min(REMINDER_STEPS) <= departure - at <= REMINDER_HORIZON


LONG_AGO = local(1, 12)


@pytest.mark.parametrize(
    ("now", "agreed_at", "expected"),
    [
        (local(10, 15, 59), LONG_AGO, None),
        (local(10, 16), LONG_AGO, local(10, 16)),
        # Only the latest one, however many were missed, and not right before the next one.
        (local(10, 16, 49), LONG_AGO, local(10, 16)),
        (local(10, 16, 50), LONG_AGO, None),
        (local(10, 17), LONG_AGO, local(10, 17)),
        (local(10, 17, 59), LONG_AGO, local(10, 17, 30)),
        (local(10, 18), LONG_AGO, None),
        # Agreed on late: only what was still ahead.
        (local(10, 16, 5), local(10, 16, 1), None),
        (local(10, 17), local(10, 16, 1), local(10, 17)),
        (local(10, 17), local(10, 17), local(10, 17)),
        (local(10, 17, 45), local(10, 17, 31), None),
    ],
)
def test_the_reminder_that_counts(
    now: datetime, agreed_at: datetime, expected: datetime | None
) -> None:
    assert due_reminder(local(10, 18), agreed_at, now) == expected


def test_none_counts_at_night() -> None:
    assert due_reminder(local(10, 7, 15), LONG_AGO, local(9, 21, 59)) == local(9, 21)
    assert due_reminder(local(10, 7, 15), LONG_AGO, local(9, 22)) is None
    assert due_reminder(local(10, 7, 15), LONG_AGO, local(10, 7)) == local(9, 21)


@pytest.mark.parametrize("kind", sorted(REMINDERS))
@pytest.mark.parametrize(
    ("left", "said", "ttl"),
    [
        (120, "em cerca de 2 horas", 10),
        (111, "em cerca de 2 horas", 1),
        (60, "em cerca de 1 hora", 10),
        (30, "em cerca de 30 minutos", 10),
        (29, "em cerca de 30 minutos", 9),
        # Too far from any of them to say one. It waits until the next one, or the departure.
        (90, None, 30),
        (10 * 60, None, 8 * 60),
        (5, None, 5),
    ],
)
def test_the_text_says_how_long_is_left_only_if_it_is_true(
    kind: NoticeKind, left: int, said: str | None, ttl: int
) -> None:
    notice = Notice(new_id(), new_id(), kind, new_id(), is_test=False)
    push = write_push(notice, "token", "key", left * MINUTE)
    if said is None:
        assert push.body == write_push(notice, "token", "key").body
        assert not any(character.isdigit() for character in push.body)
    else:
        assert said in push.body
    assert push.ttl_seconds == ttl * 60 < TTL.total_seconds()
