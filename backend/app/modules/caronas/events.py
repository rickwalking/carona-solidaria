"""Domain events of the Caronas context. `service` re-exports them for other contexts.

Nobody is notified of the bookings that end with an offer one by one: `RideOfferCancelled`
covers them. Rides that end with their church event publish nothing: `EventCancelled` does.
"""

import uuid

from app.shared.events import DomainEvent


class RideOfferCreated(DomainEvent):
    offer_id: uuid.UUID


class RideOfferChanged(DomainEvent):
    """The departure or the origin moved after passengers were accepted (EC-B5)."""

    offer_id: uuid.UUID


class RideOfferCancelled(DomainEvent):
    """Its passengers are the bookings whose `cancelled_at` is the offer's."""

    offer_id: uuid.UUID


class RideRequestCreated(DomainEvent):
    request_id: uuid.UUID


class SeatRequested(DomainEvent):
    """A passenger asked for a seat. The driver answers."""

    booking_id: uuid.UUID


class RideInvited(DomainEvent):
    """A driver offered a seat to a request. The passenger answers."""

    booking_id: uuid.UUID


class BookingAccepted(DomainEvent):
    booking_id: uuid.UUID


class BookingDeclined(DomainEvent):
    booking_id: uuid.UUID


class BookingCancelled(DomainEvent):
    """The booking's status tells which party left."""

    booking_id: uuid.UUID


class SearchLimitReached(DomainEvent):
    """A member was shown the most people allowed for a church event (ADR 0005)."""

    member_id: uuid.UUID
    church_event_id: uuid.UUID


class NoShowReported(DomainEvent):
    """A member was marked as a no-show for the second time or more in `NO_SHOW_PERIOD`.
    Coordinators are told; nobody else ever learns the count."""

    member_id: uuid.UUID
    booking_id: uuid.UUID
