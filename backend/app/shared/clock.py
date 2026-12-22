"""Clock port, so services and policies can be tested at a fixed instant."""

from datetime import UTC, date, datetime
from typing import Protocol
from zoneinfo import ZoneInfo

# Days begin at local midnight (plan EC-T1).
LOCAL_TIME = ZoneInfo("America/Sao_Paulo")


def local_date(instant: datetime) -> date:
    return instant.astimezone(LOCAL_TIME).date()


class Clock(Protocol):
    def now(self) -> datetime:
        """The current instant, timezone-aware, in UTC."""
        ...


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(UTC)
