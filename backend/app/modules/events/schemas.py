"""Events API DTOs."""

import uuid
from datetime import datetime
from typing import Annotated

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

from app.core.pagination import Page

# No control characters, except line breaks and tabs in the description.
Line = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=120, pattern=r"^[^\x00-\x1f\x7f]+$"
    ),
]
Paragraphs = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=2000,
        pattern=r"^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+$",
    ),
]


class VenuePoint(BaseModel):
    """Where the event is. Public, unlike the members' own points."""

    model_config = ConfigDict(from_attributes=True)

    lat: Annotated[float, Field(ge=-90, le=90)]
    lng: Annotated[float, Field(ge=-180, le=180)]


class EventUpdate(BaseModel):
    """Everything a coordinator can edit. It replaces the current values."""

    title: Line
    description: Paragraphs | None = None
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    venue_name: Line
    venue_point: VenuePoint


class EventCreate(EventUpdate):
    is_test: bool = False


class EventRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    description: str | None
    starts_at: datetime
    ends_at: datetime
    venue_name: str
    venue_point: VenuePoint
    is_active: bool = Field(description="False once the event is cancelled.")


class ManagedEvent(EventRead):
    """What the admin console shows. Not part of the API contract."""

    is_test: bool


class EventPage(Page[EventRead]):
    """Upcoming events, the soonest first."""
