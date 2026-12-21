"""Events over HTTP and the real database."""

import json
from collections.abc import AsyncIterator
from datetime import timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.main import create_app
from app.modules.events.models import ChurchEvent
from app.modules.events.repository import EventsRepository
from app.modules.events.service import EventNotFoundError, EventsService
from app.modules.membership.models import (
    Member,
    MemberStatus,
    NotACoordinatorError,
    Role,
    SuspensionReason,
)
from app.modules.membership.repository import MembershipRepository
from app.modules.membership.service import MembershipService
from tests.helpers.clock import FakeClock
from tests.helpers.database import Database
from tests.helpers.events import event_data, make_event
from tests.helpers.http import client_for
from tests.helpers.membership import make_member
from tests.helpers.providers import FakeProviders, make_auth, make_auth_settings
from tests.helpers.server import access_token

HOUR = timedelta(hours=1)


class Api:
    def __init__(self, app: FastAPI, client: httpx.AsyncClient, session: AsyncSession) -> None:
        self.app, self.client, self.session = app, client, session
        self.clock = FakeClock()
        app.state.auth = make_auth(FakeProviders(), self.clock)
        self.coordinator = make_member(self.clock.now(), role=Role.COORDINATOR)

    @property
    def events(self) -> EventsService:
        state = self.app.state
        membership = MembershipService(
            MembershipRepository(self.session), state.auth, state.settings.consent_versions
        )
        return EventsService(EventsRepository(self.session), membership, self.clock)

    async def add(self, *rows: object) -> None:
        self.session.add_all(rows)
        await self.session.flush()

    async def member(
        self, *, is_test: bool = False, status: MemberStatus = MemberStatus.APPROVED
    ) -> Member:
        member = make_member(self.clock.now(), status)
        member.is_test = is_test
        await self.add(member)
        return member

    def event(self, **state: Any) -> ChurchEvent:
        return make_event(self.clock.now(), self.coordinator.id, **state)

    async def get(self, path: str, member: Member, **params: Any) -> httpx.Response:
        headers = {"Authorization": f"Bearer {access_token(self.app, member)}"}
        return await self.client.get(f"/api/v1{path}", headers=headers, params=params)


@pytest.fixture
async def api(database: Database, db_session: AsyncSession) -> AsyncIterator[Api]:
    app = create_app(make_auth_settings(database_url=database.url("carona_app")))
    app.dependency_overrides[get_session] = lambda: db_session
    async with client_for(app) as client:
        api = Api(app, client, db_session)
        await api.add(api.coordinator)
        yield api


def ids(response: httpx.Response) -> list[str]:
    assert response.status_code == 200, response.text
    return [item["id"] for item in response.json()["items"]]


async def test_approved_member_lists_and_views_events(api: Api) -> None:
    member = await api.member()
    created = await api.events.create(event_data(api.clock.now()), by=api.coordinator.id)
    listed = await api.get("/events", member)
    assert listed.status_code == 200
    expected = {
        "id": str(created.id),
        "title": "Culto de Domingo",
        "description": "Primeira linha\nSegunda linha",
        "starts_at": created.starts_at.isoformat().replace("+00:00", "Z"),
        "ends_at": created.ends_at.isoformat().replace("+00:00", "Z"),
        "venue_name": "Templo de Teste",
        "venue_point": {"lat": -10.5, "lng": -50.25},
        "is_active": True,
    }
    assert listed.json() == {"items": [expected], "next_cursor": None}
    detail = await api.get(f"/events/{created.id}", member)
    assert (detail.status_code, detail.json()) == (200, expected)


@pytest.mark.parametrize("path", ["/events", "/events/00000000-0000-7000-8000-000000000000"])
async def test_pending_member_is_blocked(api: Api, path: str) -> None:
    response = await api.get(path, await api.member(status=MemberStatus.PENDING))
    assert (response.status_code, response.json()["type"]) == (403, "member-not-approved")


async def test_cohorts_see_only_their_own_events(api: Api) -> None:
    real, test = api.event(), api.event(is_test=True)
    await api.add(real, test)
    for is_test, own, other in ((False, real, test), (True, test, real)):
        member = await api.member(is_test=is_test)
        assert ids(await api.get("/events", member)) == [str(own.id)]
        assert (await api.get(f"/events/{own.id}", member)).status_code == 200
        hidden = await api.get(f"/events/{other.id}", member)
        assert (hidden.status_code, hidden.json()["type"]) == (404, "event-not-found")
        with pytest.raises(EventNotFoundError):
            await api.events.require_open(other.id, is_test=is_test)


async def test_list_has_ongoing_and_upcoming_events_and_detail_has_all(api: Api) -> None:
    member = await api.member()
    ongoing, soon, later = (api.event(starts_in=t) for t in (-HOUR, HOUR, 48 * HOUR))
    ended, cancelled = api.event(starts_in=-2 * HOUR), api.event(is_active=False)
    await api.add(later, ended, cancelled, soon, ongoing)
    assert ids(await api.get("/events", member)) == [str(e.id) for e in (ongoing, soon, later)]
    for event in (ended, cancelled):
        detail = await api.get(f"/events/{event.id}", member)
        assert (detail.status_code, detail.json()["is_active"]) == (200, event.is_active)


async def test_pages_cover_every_event_once(api: Api) -> None:
    """Also events that start at the same instant."""
    member = await api.member()
    events = [api.event(starts_in=HOUR * (1 + i // 3)) for i in range(7)]
    await api.add(*reversed(events))
    seen: list[str] = []
    sizes: list[int] = []
    cursor: dict[str, str] = {}
    while True:
        response = await api.get("/events", member, limit=3, **cursor)
        page = ids(response)
        seen += page
        sizes.append(len(page))
        if (following := response.json()["next_cursor"]) is None:
            break
        cursor = {"cursor": following}
    assert sizes == [3, 3, 1]
    assert seen == [str(e.id) for e in sorted(events, key=lambda e: (e.starts_at, e.id))]


@pytest.mark.parametrize(
    ("params", "code"),
    [
        ({"cursor": "x"}, "invalid-cursor"),
        ({"limit": 0}, "validation-error"),
        ({"limit": 101}, "validation-error"),
    ],
)
async def test_invalid_page_parameters(api: Api, params: dict[str, Any], code: str) -> None:
    response = await api.get("/events", await api.member(), **params)
    assert (response.status_code, response.json()["type"]) == (422, code)


async def test_cancelling_emits_event_cancelled(api: Api) -> None:
    event = api.event()
    await api.add(event)
    await api.events.cancel(event.id, by=api.coordinator.id)
    assert ids(await api.get("/events", await api.member())) == []
    raw = await api.session.scalar(text("SELECT message::text FROM pgmq.q_domain_events"))
    message = json.loads(raw or "")
    assert message["type"] == "EventCancelled"
    assert message["data"].keys() == {"event_id", "church_event_id"}
    assert message["data"]["church_event_id"] == str(event.id)


async def test_edited_event_is_what_members_see(api: Api) -> None:
    now = api.clock.now()
    event = api.event()
    await api.add(event)
    data = event_data(now, title="Vigília", starts_at=now + HOUR, ends_at=now + 3 * HOUR)
    await api.events.update(event.id, data, by=api.coordinator.id)
    api.session.expunge_all()  # Read it back from the database.
    detail = (await api.get(f"/events/{event.id}", await api.member())).json()
    assert detail["title"] == "Vigília"
    assert detail["starts_at"] == data.starts_at.isoformat().replace("+00:00", "Z")


@pytest.mark.parametrize(
    ("role", "status", "of_test_cohort", "manages_real", "manages_test"),
    [
        (Role.COORDINATOR, MemberStatus.APPROVED, False, True, False),
        (Role.ADMIN, MemberStatus.APPROVED, False, True, True),
        (Role.COORDINATOR, MemberStatus.APPROVED, True, False, True),
        (Role.ADMIN, MemberStatus.APPROVED, True, False, True),
        (Role.MEMBER, MemberStatus.APPROVED, False, False, False),
        (Role.COORDINATOR, MemberStatus.SUSPENDED, False, False, False),
    ],
)
async def test_who_manages_events(
    api: Api,
    role: Role,
    status: MemberStatus,
    of_test_cohort: bool,
    manages_real: bool,
    manages_test: bool,
) -> None:
    caller = make_member(api.clock.now(), status, role)
    caller.is_test = of_test_cohort
    if status is MemberStatus.SUSPENDED:
        caller.suspension_reason = SuspensionReason.COORDINATOR
    await api.add(caller)
    for is_test, allowed in ((False, manages_real), (True, manages_test)):
        event = api.event(is_test=is_test)
        await api.add(event)
        data = event_data(api.clock.now(), is_test=is_test)
        for act in (
            lambda data=data: api.events.create(data, by=caller.id),
            lambda event=event, data=data: api.events.update(event.id, data, by=caller.id),
            lambda event=event: api.events.cancel(event.id, by=caller.id),
        ):
            if allowed:
                await act()
            else:
                with pytest.raises(NotACoordinatorError):
                    await act()
        assert event.is_active is not allowed


async def test_database_refuses_an_event_that_ends_before_it_starts(api: Api) -> None:
    with pytest.raises(IntegrityError, match="ck_church_events_schedule"):
        await api.add(api.event(lasts=-HOUR))


async def test_app_role_cannot_delete_events(api: Api) -> None:
    with pytest.raises(DBAPIError) as error:
        await api.session.execute(text("DELETE FROM church_events"))
    assert getattr(error.value.orig, "sqlstate", None) == "42501"


async def test_is_test_can_be_the_target_of_a_composite_foreign_key(api: Api) -> None:
    unique = await api.session.scalar(
        text(
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint"
            " WHERE conrelid = 'church_events'::regclass AND contype = 'u'"
        )
    )
    assert unique == "UNIQUE (id, is_test)"
