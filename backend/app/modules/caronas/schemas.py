"""Caronas API DTOs. `*_area_point` is the centre of a fixed 500 m cell (ADR 0005). Only one
response has an exact point: `RevealToDriver`."""

import uuid
from datetime import date, datetime
from typing import Annotated, Literal, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.core.pagination import Page
from app.modules.caronas.models import (
    LOCATION_CHANGES_PER_DAY,
    MAX_SEATS,
    BookingStatus,
    Direction,
    OfferStatus,
    Party,
    RequestStatus,
)
from app.modules.caronas.privacy import MAX_RADIUS_M
from app.modules.membership.service import DETAILS_MAX_LENGTH, ReportReason
from app.shared.geo import GeoPoint

Seats = Annotated[
    int, Field(ge=1, le=MAX_SEATS, description="Everybody who travels, children included.")
]
Minors = Annotated[
    int, Field(ge=0, lt=MAX_SEATS, description="How many of the seats are for children.")
]
# No control characters: other members read these. Line breaks are allowed in the notes.
Vehicle = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=80, pattern=r"^[^\x00-\x1f\x7f]+$"
    ),
]
Notes = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=200,
        pattern=r"^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+$",
    ),
]


class ExactPoint(BaseModel):
    """A private place. No answer has one, except the reveal to the driver and the member's own
    export."""

    model_config = ConfigDict(hide_input_in_errors=True, from_attributes=True)

    lat: Annotated[float, Field(ge=-90, le=90)]
    lng: Annotated[float, Field(ge=-180, le=180)]

    def to_geo(self) -> GeoPoint:
        return GeoPoint(lat=self.lat, lng=self.lng)


class AreaPoint(BaseModel):
    """The centre of a fixed cell of about 500 m."""

    model_config = ConfigDict(from_attributes=True)

    lat: float
    lng: float


class LocationUpdate(BaseModel):
    point: ExactPoint


class LocationRead(BaseModel):
    area_point: AreaPoint | None = Field(description="Null until a location is saved.")
    changes_left_today: Annotated[int, Field(ge=0, le=LOCATION_CHANGES_PER_DAY)]


class OfferCreate(BaseModel):
    direction: Direction = Direction.ROUND_TRIP
    departure_at: AwareDatetime
    seats_total: Annotated[int, Field(ge=1, le=MAX_SEATS, description="Free seats offered.")]
    vehicle_description: Vehicle
    notes: Notes | None = None
    origin_point: ExactPoint | None = Field(
        default=None, description="Where the driver leaves from. Default: the saved location."
    )


class OfferUpdate(BaseModel):
    """Only the fields that are sent change. Null means the same as not sent, except for
    `notes`, which it clears."""

    direction: Direction | None = None
    departure_at: AwareDatetime | None = None
    seats_total: Annotated[int, Field(ge=1, le=MAX_SEATS)] | None = None
    vehicle_description: Vehicle | None = None
    notes: Notes | None = None
    origin_point: ExactPoint | None = None


class OfferRepeat(BaseModel):
    event_id: uuid.UUID = Field(description="The event to come that the copy is for.")


class _Travellers(BaseModel):
    accompanying_minors: Minors = 0

    def _check_minors(self, seats: int) -> None:
        if self.accompanying_minors >= seats:
            raise ValueError("one of the seats is the adult's")


class RequestCreate(_Travellers):
    direction: Direction = Direction.ROUND_TRIP
    seats_needed: Seats = 1
    notes: Notes | None = None
    pickup_point: ExactPoint | None = Field(
        default=None, description="Where to be picked up. Default: the saved location."
    )

    @model_validator(mode="after")
    def _check(self) -> Self:
        self._check_minors(self.seats_needed)
        return self


class BookingCreate(_Travellers):
    """Either a direct booking, with `direction` and `seats`; or one from the member's own open
    request, with `request_id` alone, because the request has all the rest."""

    request_id: uuid.UUID | None = None
    direction: Direction | None = Field(
        default=None, description="Required without `request_id`. Within the offer's direction."
    )
    seats: Seats | None = Field(default=None, description="Required without `request_id`.")
    pickup_point: ExactPoint | None = Field(
        default=None, description="Where to be picked up. Default: the saved location."
    )

    @model_validator(mode="after")
    def _check(self) -> Self:
        if self.request_id is not None:
            if self.model_fields_set - {"request_id"}:
                raise ValueError("a booking from a request takes everything from it")
        elif self.direction is None or self.seats is None:
            raise ValueError("a direct booking needs direction and seats")
        else:
            self._check_minors(self.seats)
        return self


class InviteCreate(BaseModel):
    offer_id: uuid.UUID = Field(description="One of the driver's own offers for the event.")
    direction: Direction | None = Field(
        default=None, description="Default: every leg that the offer and the request share."
    )


class NearbyQuery(BaseModel):
    """The centre is used for this search only: it is neither stored nor logged."""

    model_config = ConfigDict(hide_input_in_errors=True)

    lat: Annotated[float, Field(ge=-90, le=90, allow_inf_nan=False)]
    lng: Annotated[float, Field(ge=-180, le=180, allow_inf_nan=False)]
    radius_m: Annotated[int, Field(ge=1, le=MAX_RADIUS_M)] = MAX_RADIUS_M

    def centre(self) -> GeoPoint:
        return GeoPoint(lat=self.lat, lng=self.lng)


class ReportCreate(BaseModel):
    """About the other party of a booking. Only coordinators read it."""

    model_config = ConfigDict(hide_input_in_errors=True)

    reason: ReportReason
    details: (
        Annotated[
            str,
            StringConstraints(
                strip_whitespace=True,
                min_length=1,
                max_length=DETAILS_MAX_LENGTH,
                pattern=r"^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+$",
            ),
        ]
        | None
    ) = Field(default=None, description="What happened, in the member's words.")


class Counterpart(BaseModel):
    """The other person of a booking, or the owner of a ride that a search found."""

    model_config = ConfigDict(from_attributes=True)

    first_name: str | None = Field(description="Null once the account was deleted.")
    tile: Annotated[int, Field(ge=0, le=167, description="Which avatar picture to draw.")]


class BookingRead(BaseModel):
    """A booking as one of its two parties sees it."""

    id: uuid.UUID
    offer_id: uuid.UUID
    event_id: uuid.UUID
    request_id: uuid.UUID | None
    role: Party = Field(description="Which party the caller is.")
    counterpart: Counterpart
    direction: Direction
    departure_at: datetime
    seats: Seats
    accompanying_minors: Minors
    status: BookingStatus
    initiated_by: Party = Field(description="The other party answers while it is pending.")
    pickup_area_point: AreaPoint | None = Field(
        description="For the driver only, while the booking is pending or accepted."
    )
    created_at: datetime
    decided_at: datetime | None
    cancelled_at: datetime | None


class RevealToDriver(BaseModel):
    """What the driver learns about the passenger of an accepted booking."""

    role: Literal["driver"]
    phone: str
    pickup_point: ExactPoint


class RevealToPassenger(BaseModel):
    """What the passenger learns about the driver. Never where they leave from."""

    role: Literal["passenger"]
    name: str
    phone: str
    vehicle_description: str


type RevealRead = Annotated[RevealToDriver | RevealToPassenger, Field(discriminator="role")]


Distance = Annotated[
    int, Field(description="From the centre of the search to the area point, rounded to 100 m.")
]


class NearbyOfferPublic(BaseModel):
    """An offer as other members see it."""

    id: uuid.UUID
    driver: Counterpart
    direction: Direction
    departure_at: datetime
    origin_area_point: AreaPoint
    distance_m: Distance
    seats_left: int
    notes: str | None


class NearbyOffers(BaseModel):
    items: list[NearbyOfferPublic] = Field(description="The nearest first, 50 at most.")


class NearbyRequestPublic(BaseModel):
    """A request as drivers see it."""

    id: uuid.UUID
    passenger: Counterpart
    direction: Direction
    pickup_area_point: AreaPoint
    distance_m: Distance
    seats_needed: Seats
    accompanying_minors: Minors
    notes: str | None


class NearbyRequests(BaseModel):
    items: list[NearbyRequestPublic] = Field(description="The nearest first, 50 at most.")


class OfferRead(BaseModel):
    """An offer as its driver sees it."""

    id: uuid.UUID
    event_id: uuid.UUID
    direction: Direction
    departure_at: datetime
    origin_area_point: AreaPoint
    seats_total: int
    seats_taken: int = Field(description="Of the accepted bookings.")
    vehicle_description: str
    notes: str | None
    notes_hidden: bool = Field(description="A coordinator hid the notes from other members.")
    status: OfferStatus
    created_at: datetime
    bookings: list[BookingRead]


class RequestRead(BaseModel):
    """A request as its passenger sees it."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    event_id: uuid.UUID
    direction: Direction
    pickup_area_point: AreaPoint
    seats_needed: Seats
    accompanying_minors: Minors
    notes: str | None
    notes_hidden: bool = Field(description="A coordinator hid the notes from other members.")
    status: RequestStatus
    created_at: datetime


class RideEvent(BaseModel):
    """The church event that a group of rides is for."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    starts_at: datetime
    ends_at: datetime
    venue_name: str
    is_active: bool = Field(description="False once the event is cancelled.")


class EventRides(BaseModel):
    event: RideEvent
    offers: list[OfferRead] = Field(description="Offers that the caller drives.")
    requests: list[RequestRead]
    bookings: list[BookingRead] = Field(description="Bookings where the caller is the passenger.")


class LocationExport(BaseModel):
    """The saved location, for the export of the member's own data (LGPD)."""

    model_config = ConfigDict(from_attributes=True)

    point: ExactPoint | None
    changed_on: date


class OfferExport(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    event_id: uuid.UUID
    direction: Direction
    departure_at: datetime
    origin_point: ExactPoint | None = Field(description="Null once the exact point expired.")
    origin_area_point: AreaPoint | None
    seats_total: int
    vehicle_description: str
    notes: str | None
    status: OfferStatus
    created_at: datetime
    cancelled_at: datetime | None


class RequestExport(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    event_id: uuid.UUID
    direction: Direction
    pickup_point: ExactPoint | None
    pickup_area_point: AreaPoint | None
    seats_needed: int
    accompanying_minors: int
    notes: str | None
    status: RequestStatus
    created_at: datetime


class BookingExport(BaseModel):
    """A booking of the member as a passenger. The ones on their offers are about others."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    offer_id: uuid.UUID
    event_id: uuid.UUID
    request_id: uuid.UUID | None
    direction: Direction
    pickup_point: ExactPoint | None = Field(description="Null if it is the request's.")
    pickup_area_point: AreaPoint | None
    seats: int
    accompanying_minors: int
    status: BookingStatus
    initiated_by: Party
    created_at: datetime
    decided_at: datetime | None
    cancelled_at: datetime | None


class SearchesExport(BaseModel):
    """Nearby searches of a day, for the daily limit."""

    model_config = ConfigDict(from_attributes=True)

    day: date
    nearby_calls: int


class ExposureExport(BaseModel):
    """How many people the member was shown for an event. Not who: that is about them."""

    event_id: uuid.UUID
    people_shown: int


class RidesExport(BaseModel):
    """Everything this context holds about a member, exact points included. Never the answer
    of a ride endpoint: only `GET /me/export` returns it, to the member."""

    location: LocationExport | None
    offers: list[OfferExport]
    requests: list[RequestExport]
    bookings: list[BookingExport]
    searches: list[SearchesExport]
    exposure: list[ExposureExport]


class EventRidesPage(Page[EventRides]):
    """The caller's rides, one item per event."""
