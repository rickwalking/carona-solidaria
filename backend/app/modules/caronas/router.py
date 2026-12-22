"""Ride offers, requests, bookings and the saved location. Every route is for approved
members, and every change goes through `guard_mutation`."""

import uuid
from http import HTTPStatus
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Response

from app.core.errors import problem_doc
from app.core.pagination import PageCursor, PageLimit
from app.core.system.idempotency import IdempotentRoute
from app.modules.caronas.deps import Caronas
from app.modules.caronas.schemas import (
    BookingCreate,
    BookingRead,
    EventRidesPage,
    InviteCreate,
    LocationRead,
    LocationUpdate,
    NearbyOffers,
    NearbyQuery,
    NearbyRequests,
    OfferCreate,
    OfferRead,
    OfferRepeat,
    OfferUpdate,
    ReportCreate,
    RequestCreate,
    RequestRead,
    RevealRead,
)
from app.modules.membership.deps import ApprovedUser, guard_mutation

router = APIRouter(
    tags=["caronas"],
    route_class=IdempotentRoute,
    responses={
        401: problem_doc("`not-authenticated`"),
        403: problem_doc("`member-not-approved` or `consent-required`"),
    },
)
MUTATION = [Depends(guard_mutation)]


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


PRIVATE = [Depends(_no_store)]


def _errors(
    not_found: str | None = None, conflict: str | None = None, invalid: str = ""
) -> dict[int | str, dict[str, Any]]:
    """The errors of a mutation, on top of the ones that all routes have."""
    responses: dict[int | str, dict[str, Any]] = {
        422: problem_doc(
            f"`validation-error`, {invalid}`invalid-idempotency-key` or `idempotency-key-reused`"
        ),
        429: problem_doc("`rate-limited`"),
        503: problem_doc("`request-in-progress` or `rides-busy`: repeat it, with the same key"),
    }
    if not_found:
        responses[404] = problem_doc(not_found)
    if conflict:
        responses[409] = problem_doc(conflict)
    return responses


def _search_errors(conflict: str) -> dict[int | str, dict[str, Any]]:
    return {
        404: problem_doc("`event-not-found`"),
        409: problem_doc(conflict),
        422: problem_doc(
            "`validation-error` or `search-too-far` (2 km from the member's own area)"
        ),
        429: problem_doc("`nearby-limit` (200 searches a day, both kinds together)"),
        503: problem_doc("`rides-busy`: repeat it"),
    }


# --- saved location ---------------------------------------------------------------------


@router.get("/me/location", operation_id="getMyLocation")
async def get_location(member: ApprovedUser, caronas: Caronas) -> LocationRead:
    """The area of the member's saved location. The exact point is never returned."""
    return await caronas.get_location(member.id)


@router.put(
    "/me/location",
    operation_id="saveMyLocation",
    dependencies=MUTATION,
    responses=_errors()
    | {429: problem_doc("`location-change-limit` (3 changes a day) or `rate-limited`")},
)
async def save_location(
    body: LocationUpdate, member: ApprovedUser, caronas: Caronas
) -> LocationRead:
    """Set or replace the saved location. Saving the same point again is not a change."""
    return await caronas.save_location(member.id, body.point)


# --- offers -----------------------------------------------------------------------------


@router.post(
    "/events/{event_id}/offers",
    operation_id="createOffer",
    status_code=HTTPStatus.CREATED,
    dependencies=MUTATION,
    responses=_errors(
        "`event-not-found`",
        "`event-closed`, `role-conflict` or `location-required`",
        "`invalid-departure`, ",
    ),
)
async def create_offer(
    event_id: uuid.UUID, body: OfferCreate, member: ApprovedUser, caronas: Caronas
) -> OfferRead:
    """Offer seats to an event, back from it, or both."""
    return await caronas.create_offer(member, event_id, body)


@router.patch(
    "/offers/{offer_id}",
    operation_id="updateOffer",
    dependencies=MUTATION,
    responses=_errors(
        "`offer-not-found`",
        "`event-closed`, `offer-closed`, `offer-departed`, `seats-below-accepted`,"
        " `direction-in-use` or `role-conflict`",
        "`invalid-departure`, ",
    ),
)
async def update_offer(
    offer_id: uuid.UUID, body: OfferUpdate, member: ApprovedUser, caronas: Caronas
) -> OfferRead:
    """Edit one of the driver's own offers, until it departs."""
    return await caronas.edit_offer(member, offer_id, body)


@router.delete(
    "/offers/{offer_id}",
    operation_id="cancelOffer",
    status_code=HTTPStatus.NO_CONTENT,
    dependencies=MUTATION,
    responses=_errors("`offer-not-found`", "`event-closed` or `offer-closed`"),
)
async def cancel_offer(offer_id: uuid.UUID, member: ApprovedUser, caronas: Caronas) -> None:
    """Cancel one of the driver's own offers, with its pending and accepted bookings.

    Possible until 24 h after the event has ended if there is a way back."""
    await caronas.cancel_offer(member, offer_id)


@router.post(
    "/offers/{offer_id}/repeat",
    operation_id="repeatOffer",
    status_code=HTTPStatus.CREATED,
    dependencies=MUTATION,
    responses=_errors(
        "`offer-not-found` or `event-not-found`",
        "`event-closed` or `role-conflict`",
        "`invalid-departure`, ",
    ),
)
async def repeat_offer(
    offer_id: uuid.UUID, body: OfferRepeat, member: ApprovedUser, caronas: Caronas
) -> OfferRead:
    """Offer the same ride for another event: direction, seats, vehicle, notes and where it
    starts, from any of the driver's own offers. Bookings are not copied, nor notes that a
    coordinator hid.

    It leaves as long before or after the start of the event as the old one did; a way back
    alone keeps its distance to the end. If nobody can leave then for the other event, the
    answer is `invalid-departure`, and nothing is created."""
    return await caronas.repeat_offer(member, offer_id, body.event_id)


@router.get(
    "/events/{event_id}/offers/nearby",
    operation_id="findNearbyOffers",
    dependencies=PRIVATE,
    responses=_search_errors("`event-closed` or `location-required`"),
)
async def find_nearby_offers(
    event_id: uuid.UUID,
    query: Annotated[NearbyQuery, Query()],
    member: ApprovedUser,
    caronas: Caronas,
) -> NearbyOffers:
    """Offers of others that can be booked, by the distance to their 500 m area."""
    return await caronas.nearby_offers(member, event_id, query)


# --- requests ---------------------------------------------------------------------------


@router.post(
    "/events/{event_id}/requests",
    operation_id="createRequest",
    status_code=HTTPStatus.CREATED,
    dependencies=MUTATION,
    responses=_errors(
        "`event-not-found`",
        "`event-closed`, `already-requested`, `already-booked`, `role-conflict` or"
        " `location-required`",
        "`pickup-too-far`, ",
    ),
)
async def create_request(
    event_id: uuid.UUID, body: RequestCreate, member: ApprovedUser, caronas: Caronas
) -> RequestRead:
    """Ask for a ride, so that drivers can offer one."""
    return await caronas.create_request(member, event_id, body)


@router.delete(
    "/requests/{request_id}",
    operation_id="cancelRequest",
    status_code=HTTPStatus.NO_CONTENT,
    dependencies=MUTATION,
    responses=_errors("`request-not-found`", "`event-closed` or `request-closed`"),
)
async def cancel_request(request_id: uuid.UUID, member: ApprovedUser, caronas: Caronas) -> None:
    """Cancel the member's own request, with its pending bookings and invites.

    Possible until 24 h after the event has ended if there is a way back."""
    await caronas.cancel_request(member, request_id)


@router.get(
    "/events/{event_id}/requests/nearby",
    operation_id="findNearbyRequests",
    dependencies=PRIVATE,
    responses=_search_errors("`event-closed`, `location-required` or `offer-required`"),
)
async def find_nearby_requests(
    event_id: uuid.UUID,
    query: Annotated[NearbyQuery, Query()],
    member: ApprovedUser,
    caronas: Caronas,
) -> NearbyRequests:
    """Open requests of others, by the distance to their 500 m area. Only for members with an
    open offer for the event."""
    return await caronas.nearby_requests(member, event_id, query)


# --- bookings ---------------------------------------------------------------------------


@router.post(
    "/offers/{offer_id}/bookings",
    operation_id="requestSeat",
    status_code=HTTPStatus.CREATED,
    dependencies=MUTATION,
    responses=_errors(
        "`offer-not-found` or `request-not-found`",
        "`event-closed`, `offer-closed`, `offer-departed`, `offer-full`, `own-offer`,"
        " `already-requested`, `already-booked`, `role-conflict`, `request-closed` or"
        " `location-required`",
        "`direction-mismatch`, `pickup-too-far`, ",
    ),
)
async def request_seat(
    offer_id: uuid.UUID, body: BookingCreate, member: ApprovedUser, caronas: Caronas
) -> BookingRead:
    """Ask the driver for seats, directly or from the member's own open request."""
    return await caronas.request_seat(member, offer_id, body)


@router.post(
    "/requests/{request_id}/invite",
    operation_id="inviteRequest",
    status_code=HTTPStatus.CREATED,
    dependencies=MUTATION,
    responses=_errors(
        "`request-not-found` or `offer-not-found`",
        "`event-closed`, `offer-closed`, `offer-departed`, `offer-full`, `own-offer`,"
        " `already-requested`, `already-booked`, `role-conflict` or `request-closed`",
        "`direction-mismatch`, ",
    ),
)
async def invite_request(
    request_id: uuid.UUID, body: InviteCreate, member: ApprovedUser, caronas: Caronas
) -> BookingRead:
    """Offer the requested seats on one of the driver's own offers."""
    return await caronas.invite(member, request_id, body)


@router.get(
    "/bookings/{booking_id}",
    operation_id="getBooking",
    responses={404: problem_doc("`booking-not-found`")},
)
async def get_booking(booking_id: uuid.UUID, member: ApprovedUser, caronas: Caronas) -> BookingRead:
    """A booking, for its driver and its passenger."""
    return await caronas.get_booking(member, booking_id)


@router.get(
    "/bookings/{booking_id}/reveal",
    operation_id="revealBooking",
    dependencies=PRIVATE,
    responses={404: problem_doc("`booking-not-found`, also when there is nothing to reveal")},
)
async def reveal_booking(
    booking_id: uuid.UUID, member: ApprovedUser, caronas: Caronas
) -> RevealRead:
    """The other party's contact, and for the driver the exact pickup point.

    Only while the booking is accepted, until the event ends, or 2 h later if the booking has a
    way back."""
    return await caronas.reveal(member, booking_id)


@router.post(
    "/bookings/{booking_id}/accept",
    operation_id="acceptBooking",
    dependencies=MUTATION,
    responses=_errors(
        "`booking-not-found`",
        "`event-closed`, `offer-closed`, `offer-departed`, `offer-full`, `already-booked`,"
        " `role-conflict` or `invalid-booking-transition`",
    ),
)
async def accept_booking(
    booking_id: uuid.UUID, member: ApprovedUser, caronas: Caronas
) -> BookingRead:
    """Accept the other party's seat request or invite."""
    return await caronas.accept(member, booking_id)


@router.post(
    "/bookings/{booking_id}/decline",
    operation_id="declineBooking",
    dependencies=MUTATION,
    responses=_errors("`booking-not-found`", "`event-closed` or `invalid-booking-transition`"),
)
async def decline_booking(
    booking_id: uuid.UUID, member: ApprovedUser, caronas: Caronas
) -> BookingRead:
    """Refuse the other party's seat request or invite.

    Possible until 24 h after the event has ended if there is a way back."""
    return await caronas.decline(member, booking_id)


@router.post(
    "/bookings/{booking_id}/cancel",
    operation_id="cancelBooking",
    dependencies=MUTATION,
    responses=_errors("`booking-not-found`", "`event-closed` or `invalid-booking-transition`"),
)
async def cancel_booking(
    booking_id: uuid.UUID, member: ApprovedUser, caronas: Caronas
) -> BookingRead:
    """Leave a pending or accepted booking, as either party.

    Possible until 24 h after the event has ended if there is a way back."""
    return await caronas.cancel_booking(member, booking_id)


@router.post(
    "/bookings/{booking_id}/no-show",
    operation_id="markNoShow",
    status_code=HTTPStatus.NO_CONTENT,
    dependencies=MUTATION,
    responses=_errors(
        "`booking-not-found`",
        "`event-closed`, `no-show-too-early` or `invalid-booking-transition`",
    ),
)
async def mark_no_show(booking_id: uuid.UUID, member: ApprovedUser, caronas: Caronas) -> None:
    """Say that the other party of an accepted booking did not come: from its departure until
    24 h after the event ends. One mark per booking, by either party; the answer is the same
    when there is one already. Only coordinators see the marks."""
    await caronas.mark_no_show(member, booking_id)


# --- safety: from a booking, because another member is never an id ------------------------


@router.post(
    "/bookings/{booking_id}/block",
    operation_id="blockCounterpart",
    status_code=HTTPStatus.NO_CONTENT,
    dependencies=MUTATION,
    responses=_errors("`booking-not-found`"),
)
async def block_counterpart(booking_id: uuid.UUID, member: ApprovedUser, caronas: Caronas) -> None:
    """Block the other party of any booking of the caller's, whatever its status. The two then
    never see each other's rides, and their bookings that are not over end. The other person
    is not told. Blocking again answers the same."""
    await caronas.block_counterpart(member, booking_id)


@router.post(
    "/bookings/{booking_id}/reports",
    operation_id="reportCounterpart",
    status_code=HTTPStatus.NO_CONTENT,
    dependencies=MUTATION,
    responses=_errors("`booking-not-found`")
    | {429: problem_doc("`report-limit` (10 reports a day) or `rate-limited`")},
)
async def report_counterpart(
    booking_id: uuid.UUID, body: ReportCreate, member: ApprovedUser, caronas: Caronas
) -> None:
    """Report the other party of any booking of the caller's to the coordinators. Only they
    read it; the other person is not told."""
    await caronas.report_counterpart(member, booking_id, body)


# --- the member's rides -----------------------------------------------------------------


@router.get(
    "/me/rides",
    operation_id="listMyRides",
    responses={422: problem_doc("`validation-error` or `invalid-cursor`")},
)
async def list_my_rides(
    member: ApprovedUser,
    caronas: Caronas,
    past: Annotated[
        bool, Query(description="Past and cancelled events of the last 90 days, latest first.")
    ] = False,
    cursor: PageCursor = None,
    limit: PageLimit = 50,
) -> EventRidesPage:
    """The member's offers, requests and bookings, by event."""
    return await caronas.my_rides(member.id, upcoming=not past, cursor=cursor, limit=limit)
