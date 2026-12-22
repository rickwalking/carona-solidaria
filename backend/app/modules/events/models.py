"""ChurchEvent aggregate: schedule, venue and cancellation."""

import uuid
from datetime import UTC, datetime, timedelta
from http import HTTPStatus

from sqlalchemy import CheckConstraint, ForeignKey, Index, UniqueConstraint, false, true
from sqlalchemy.orm import Mapped, mapped_column

from app.core.errors import AppError
from app.modules.events.events import EventCancelled, EventPublished, EventRescheduled
from app.shared.events import RecordsEvents
from app.shared.geo import GeoPoint, GeoPointType
from app.shared.orm import Base, UUIDPrimaryKey


class EventClosedError(AppError):
    """Cancelled or already over."""

    status = HTTPStatus.CONFLICT
    code = "event-closed"


class EventAlreadyStartedError(AppError):
    status = HTTPStatus.CONFLICT
    code = "event-already-started"


class EventCohortLockedError(AppError):
    """The event has rides."""

    status = HTTPStatus.CONFLICT
    code = "cohort-locked"


class InvalidEventScheduleError(AppError):
    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "invalid-event-schedule"


class ChurchEvent(RecordsEvents, UUIDPrimaryKey, Base):
    __tablename__ = "church_events"
    __table_args__ = (
        # Target of the composite foreign keys that keep the test cohort apart (CS-008).
        UniqueConstraint("id", "is_test"),
        CheckConstraint("ends_at > starts_at", name="schedule"),
        Index(None, "venue_point", postgresql_using="gist"),
    )

    title: Mapped[str]
    description: Mapped[str | None]
    starts_at: Mapped[datetime]
    ends_at: Mapped[datetime]
    venue_name: Mapped[str]
    # Public, unlike members' points.
    venue_point: Mapped[GeoPoint] = mapped_column(GeoPointType)
    # False once cancelled, for good.
    is_active: Mapped[bool] = mapped_column(default=True, server_default=true())
    is_test: Mapped[bool] = mapped_column(default=False, server_default=false())
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))

    def check_open(self, now: datetime, grace: timedelta = timedelta(0)) -> None:
        """Not cancelled, and not over, or not longer than `grace` ago."""
        if not self.is_active or self.ends_at + grace <= now:
            raise EventClosedError

    def schedule(self, starts_at: datetime, ends_at: datetime, now: datetime) -> None:
        """Set the times of a new event, or move one that has not started."""
        is_new = self.starts_at is None
        if not is_new and self.starts_at <= now:
            raise EventAlreadyStartedError
        if not now < starts_at < ends_at:
            raise InvalidEventScheduleError
        self.starts_at, self.ends_at = starts_at.astimezone(UTC), ends_at.astimezone(UTC)
        event = EventPublished if is_new else EventRescheduled
        self.record_event(event(church_event_id=self.id))

    def describe(
        self, title: str, description: str | None, venue_name: str, venue_point: GeoPoint
    ) -> None:
        self.title, self.description = title, description
        self.venue_name, self.venue_point = venue_name, venue_point

    def announce(self, now: datetime) -> None:
        """To a cohort that could not see the event before. A closed one is no news."""
        if self.is_active and self.ends_at > now:
            self.record_event(EventPublished(church_event_id=self.id))

    def cancel(self, now: datetime) -> None:
        """Terminal. Existing rides are cleaned up by whoever handles the event."""
        self.check_open(now)
        self.is_active = False
        self.record_event(EventCancelled(church_event_id=self.id))
