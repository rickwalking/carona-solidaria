"""Alerts for conditions that last. An ERROR log record becomes a Sentry event."""

import logging
import time
from collections.abc import Callable

REPEAT_SECONDS = 3600
logger = logging.getLogger(__name__)


class Alerts:
    """Reports a condition when it starts and then hourly, not on every check."""

    def __init__(self, now: Callable[[], float] = time.monotonic) -> None:
        self._now = now
        self._last: dict[str, float] = {}

    def report(
        self, key: str, message: str, *, exc: BaseException | None = None, **extra: object
    ) -> None:
        last = self._last.get(key)
        is_due = last is None or self._now() - last >= REPEAT_SECONDS
        if is_due:
            self._last[key] = self._now()
        logger.log(logging.ERROR if is_due else logging.WARNING, message, exc_info=exc, extra=extra)

    def clear(self, key: str) -> None:
        self._last.pop(key, None)
