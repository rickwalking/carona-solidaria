"""Rides over HTTP with real commits, at a time that the test controls."""

import uuid
from collections.abc import AsyncIterator, Awaitable
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.main import create_app
from app.modules.caronas.models import Booking, RideOffer, RideRequest
from app.modules.events.models import ChurchEvent
from app.modules.events.repository import EventsRepository
from app.modules.events.service import EventsService
from app.modules.membership.models import Member, Role
from app.modules.membership.repository import MembershipRepository
from app.modules.membership.service import AccountService, MembershipService, SafetyService
from app.shared.geo import GeoPoint
from tests.helpers.clock import FakeClock
from tests.helpers.database import Database
from tests.helpers.events import make_event
from tests.helpers.http import client_for
from tests.helpers.membership import make_member
from tests.helpers.providers import FakeProviders, make_auth, make_auth_settings
from tests.helpers.server import Server, access_token, clean_database

HOUR = timedelta(hours=1)
# Invented places around the venue of `make_event`, in the middle of nowhere.
VENUE = GeoPoint(lat=-10.5, lng=-50.25)
ORIGIN = {"lat": -10.512345, "lng": -50.261234}
PICKUP = {"lat": -10.523456, "lng": -50.272345}


class Rides(Server):
    clock: FakeClock
    coordinator: Member
    event: ChurchEvent

    async def set_up(self) -> None:
        self.clock = FakeClock()
        self.app.state.auth = make_auth(FakeProviders(), self.clock)
        self.answers: list[str] = []
        self.coordinator = make_member(self.clock.now(), role=Role.COORDINATOR)
        self.event = make_event(self.clock.now(), self.coordinator.id)
        await self.add(self.coordinator, self.event)

    async def member(self, name: str = "Ana Souza", *, is_test: bool = False) -> Member:
        member = make_member(self.clock.now())
        member.name, member.is_test = name, is_test
        await self.add(member)
        return member

    async def new_event(self, **state: Any) -> ChurchEvent:
        event = make_event(self.clock.now(), self.coordinator.id, **state)
        await self.add(event)
        return event

    # --- requests -----------------------------------------------------------------------

    async def send(
        self,
        method: str,
        path: str,
        member: Member,
        body: Any = None,
        *,
        key: str | None = None,
        **params: Any,
    ) -> httpx.Response:
        headers = {"Authorization": f"Bearer {access_token(self.app, member)}"}
        if key is not None:
            headers["Idempotency-Key"] = key
        response = await self.client.request(
            method, f"/api/v1{path}", headers=headers, json=body, params=params
        )
        self.answers.append(response.text)
        return response

    async def try_offer(
        self,
        driver: Member,
        event: ChurchEvent | None = None,
        *,
        key: str | None = None,
        **changes: Any,
    ) -> httpx.Response:
        event = event or self.event
        departure = event.starts_at + (
            timedelta(minutes=30) if changes.get("direction") == "from_event" else -HOUR
        )
        body = {
            "departure_at": departure.isoformat(),
            "seats_total": 3,
            "vehicle_description": "Gol prata",
            "origin_point": ORIGIN,
        }
        return await self.send(
            "POST", f"/events/{event.id}/offers", driver, body | changes, key=key
        )

    async def offer(self, driver: Member, event: ChurchEvent | None = None, **changes: Any) -> str:
        return created(await self.try_offer(driver, event, **changes))

    async def try_request(
        self, passenger: Member, event: ChurchEvent | None = None, **changes: Any
    ) -> httpx.Response:
        path = f"/events/{(event or self.event).id}/requests"
        return await self.send("POST", path, passenger, {"pickup_point": PICKUP} | changes)

    async def request(
        self, passenger: Member, event: ChurchEvent | None = None, **changes: Any
    ) -> str:
        return created(await self.try_request(passenger, event, **changes))

    async def try_book(
        self, passenger: Member, offer_id: str, *, key: str | None = None, **changes: Any
    ) -> httpx.Response:
        """A direct booking, unless there is a `request_id`."""
        body = {"direction": "to_event", "seats": 1, "pickup_point": PICKUP}
        body = changes if "request_id" in changes else body | changes
        return await self.send("POST", f"/offers/{offer_id}/bookings", passenger, body, key=key)

    async def book(self, passenger: Member, offer_id: str, **changes: Any) -> str:
        return created(await self.try_book(passenger, offer_id, **changes))

    async def try_invite(
        self, driver: Member, request_id: str, offer_id: str, **changes: Any
    ) -> httpx.Response:
        body = {"offer_id": offer_id} | changes
        return await self.send("POST", f"/requests/{request_id}/invite", driver, body)

    async def answer(self, member: Member, booking_id: str, verb: str) -> httpx.Response:
        return await self.send("POST", f"/bookings/{booking_id}/{verb}", member)

    async def accepted(self, driver: Member, passenger: Member, offer_id: str, **how: Any) -> str:
        booking_id = await self.book(passenger, offer_id, **how)
        assert (await self.answer(driver, booking_id, "accept")).status_code == 200
        return booking_id

    async def live_at(self, member: Member, point: GeoPoint) -> None:
        """Save the member's location."""
        body = {"point": {"lat": point.lat, "lng": point.lng}}
        assert (await self.send("PUT", "/me/location", member, body)).status_code == 200

    async def search(
        self,
        member: Member,
        centre: GeoPoint = VENUE,
        *,
        kind: str = "offers",
        event: ChurchEvent | None = None,
        **params: Any,
    ) -> httpx.Response:
        return await self.send(
            "GET",
            f"/events/{(event or self.event).id}/{kind}/nearby",
            member,
            lat=centre.lat,
            lng=centre.lng,
            **params,
        )

    async def block(self, blocker: Member, blocked: Member) -> None:
        """As the app does it (CS-010), without a booking between the two."""
        async with self.sessions() as session:
            await SafetyService.on(session, self.clock).block(blocker.id, blocked.id)
            await session.commit()

    # --- safety (CS-010) ----------------------------------------------------------------

    async def block_from(self, member: Member, booking_id: str, **options: Any) -> httpx.Response:
        return await self.send("POST", f"/bookings/{booking_id}/block", member, **options)

    async def report(
        self, member: Member, booking_id: str, *, key: str | None = None, **body: Any
    ) -> httpx.Response:
        body = {"reason": "harassment"} | body
        path = f"/bookings/{booking_id}/reports"
        return await self.send("POST", path, member, body, key=key)

    async def no_show(self, member: Member, booking_id: str) -> httpx.Response:
        return await self.send("POST", f"/bookings/{booking_id}/no-show", member)

    # --- state --------------------------------------------------------------------------

    async def status(self, model: type[RideOffer | RideRequest | Booking], ride_id: str) -> str:
        async with self.sessions() as session:
            query = select(model.status).where(model.id == uuid.UUID(ride_id))
            status = await session.scalar(query)
            assert status is not None
            return status.value

    async def offer_of(self, booking_id: str) -> str:
        return str(
            await self.scalar(
                "SELECT offer_id FROM bookings WHERE id = :id", id=uuid.UUID(booking_id)
            )
        )

    async def offer_departure(self, offer_id: str) -> datetime:
        async with self.sessions() as session:
            query = select(RideOffer.departure_at).where(RideOffer.id == uuid.UUID(offer_id))
            departure = await session.scalar(query)
            assert departure is not None
            return departure

    async def commitments(self) -> int:
        return int(await self.scalar("SELECT count(*) FROM event_commitments"))

    async def published(self) -> list[str]:
        """Types of the messages on the queue, oldest first."""
        types = await self.scalar(
            "SELECT coalesce(array_agg(message->>'type' ORDER BY msg_id), '{}')"
            " FROM pgmq.q_domain_events"
        )
        return list(types)

    # --- coordinator actions ------------------------------------------------------------

    async def cancel_event(self, event: ChurchEvent | None = None) -> None:
        async with self.sessions() as session:
            service = EventsService(
                EventsRepository(session), self._membership(session), self.clock
            )
            await service.cancel((event or self.event).id, by=self.coordinator.id)

    async def suspend(self, member: Member) -> None:
        async with self.sessions() as session:
            await self._membership(session).suspend(member.id, by=self.coordinator.id)

    async def delete_account(self, member: Member) -> None:
        """The request alone: the rides are cancelled by the worker's step."""
        async with self.sessions() as session:
            state = self.app.state
            account = AccountService(
                session, state.auth, state.settings.consent_versions, state.personal_data
            )
            await account.request_deletion(member.id)

    def _membership(self, session: Any) -> MembershipService:
        state = self.app.state
        return MembershipService(
            MembershipRepository(session), state.auth, state.settings.consent_versions
        )


def created(response: httpx.Response) -> str:
    assert response.status_code == 201, response.text
    ride_id = response.json()["id"]
    assert isinstance(ride_id, str)
    return ride_id


def problem(response: httpx.Response) -> tuple[int, str]:
    return response.status_code, response.json()["type"]


async def refused(answer: Awaitable[httpx.Response]) -> tuple[int, str]:
    return problem(await answer)


@asynccontextmanager
async def rides_on(database: Database, engine: AsyncEngine) -> AsyncIterator[Rides]:
    app = create_app(make_auth_settings(database_url=database.url("carona_app")))
    async with clean_database(database), client_for(app) as client:
        rides = Rides(app, client, engine)
        rides.database = database
        await rides.set_up()
        yield rides
