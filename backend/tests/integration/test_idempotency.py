"""Rate limit and `Idempotency-Key` on test-only member mutations, with real commits.

The routes create church events, because no member mutation exists before CS-008.
"""

import asyncio
from collections.abc import AsyncIterator
from enum import StrEnum
from http import HTTPStatus
from typing import Any

import httpx
import pytest
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.errors import AppError
from app.core.rate_limit import MEMBER_MUTATION_LIMIT, RateLimiter
from app.core.system import repository
from app.core.system.idempotency import (
    HEADER,
    REPLAYED_HEADER,
    IdempotentRoute,
    purge_idempotency_keys,
)
from app.main import create_app
from app.modules.events.deps import Events
from app.modules.membership.deps import ApprovedUser, guard_mutation
from app.modules.membership.models import Member, MemberStatus, Role
from app.shared.clock import SystemClock
from tests.helpers.database import Database
from tests.helpers.events import event_data
from tests.helpers.http import client_for
from tests.helpers.membership import make_member
from tests.helpers.providers import make_auth_settings
from tests.helpers.server import Server, access_token, clean_database

EVENTS = "SELECT count(*) FROM church_events"
KEYS = "SELECT count(*) FROM idempotency_keys"
AGE = "UPDATE idempotency_keys SET created_at = now() - interval '{}'"


class Ending(StrEnum):
    SUCCESS = "success"
    REFUSED = "refused"
    UNAVAILABLE = "unavailable"
    CRASH = "crash"


class ThingCreate(BaseModel):
    title: str = "Culto"
    ending: Ending = Ending.SUCCESS


class RefusedError(AppError):
    status = HTTPStatus.CONFLICT
    code = "refused"


class UnavailableError(AppError):
    status = HTTPStatus.SERVICE_UNAVAILABLE
    code = "unavailable"


router = APIRouter(
    prefix="/things", route_class=IdempotentRoute, dependencies=[Depends(guard_mutation)]
)


@router.post("", status_code=HTTPStatus.CREATED)
async def create_thing(body: ThingCreate, member: ApprovedUser, events: Events) -> dict[str, str]:
    """Commits in the service first, and then ends as asked."""
    now = SystemClock().now()
    created = await events.create(event_data(now, title=body.title), by=member.id)
    if body.ending is Ending.REFUSED:
        raise RefusedError
    if body.ending is Ending.UNAVAILABLE:
        raise UnavailableError
    if body.ending is Ending.CRASH:
        raise RuntimeError("after the commit")
    return {"id": str(created.id)}


@router.delete("/{number}", status_code=HTTPStatus.NO_CONTENT)
async def delete_thing(number: int) -> None:
    return None


class Things(Server):
    member: Member

    async def send(
        self, key: str | None, method: str = "POST", path: str = "", **options: Any
    ) -> httpx.Response:
        caller = options.pop("member", self.member)
        headers = {"Authorization": f"Bearer {access_token(self.app, caller)}"}
        if key is not None:
            headers[HEADER] = key
        if method == "POST":
            options.setdefault("json", {})
        return await self.client.request(
            method, f"/api/v1/things{path}", headers=headers, **options
        )

    async def new_member(self, status: MemberStatus = MemberStatus.APPROVED) -> Member:
        # A coordinator, because the routes create church events.
        member = make_member(SystemClock().now(), status, Role.COORDINATOR)
        await self.add(member)
        return member


@pytest.fixture
async def things(database: Database, app_engine: AsyncEngine) -> AsyncIterator[Things]:
    app = create_app(make_auth_settings(database_url=database.url("carona_app")))
    nested = APIRouter()
    nested.include_router(router)
    app.include_router(nested, prefix="/api/v1")
    async with clean_database(database), client_for(app) as client:
        server = Things(app, client, app_engine)
        server.member = await server.new_member()
        yield server


def problem(response: httpx.Response) -> tuple[int, str]:
    return response.status_code, response.json()["type"]


async def test_repetition_gets_the_first_answer(things: Things) -> None:
    first = await things.send("key-1")
    again = await things.send("key-1")
    assert (first.status_code, again.status_code) == (201, 201)
    assert first.json() == again.json()
    assert (first.headers.get(REPLAYED_HEADER), again.headers[REPLAYED_HEADER]) == (None, "true")
    assert await things.scalar(EVENTS) == 1


async def test_answer_without_a_body(things: Things) -> None:
    first = await things.send("key-1", "DELETE", "/1")
    again = await things.send("key-1", "DELETE", "/1")
    assert (first.status_code, first.content) == (again.status_code, again.content) == (204, b"")
    assert again.headers[REPLAYED_HEADER] == "true"


async def test_without_a_key_every_request_runs(things: Things) -> None:
    for _ in range(2):
        assert (await things.send(None)).status_code == 201
    assert (await things.scalar(EVENTS), await things.scalar(KEYS)) == (2, 0)


async def test_double_tap_runs_once(things: Things) -> None:
    answers = await asyncio.gather(*(things.send("key-1") for _ in range(5)))
    assert {answer.status_code for answer in answers} == {201}
    assert len({answer.json()["id"] for answer in answers}) == 1
    assert sum(REPLAYED_HEADER not in answer.headers for answer in answers) == 1
    assert await things.scalar(EVENTS) == 1


@pytest.mark.parametrize(
    "other",
    [
        {"json": {"title": "Outro"}},
        {"path": "?x=1"},
        {"method": "DELETE", "path": "/1"},
    ],
    ids=["body", "query", "method-and-path"],
)
async def test_key_of_another_request_is_refused(things: Things, other: dict[str, Any]) -> None:
    first = await things.send("key-1")
    assert problem(await things.send("key-1", **other)) == (422, "idempotency-key-reused")
    # The refusal did not touch the stored answer.
    assert (await things.send("key-1")).json() == first.json()
    assert await things.scalar(EVENTS) == 1


async def test_keys_belong_to_one_member(things: Things) -> None:
    first = await things.send("key-1")
    second = await things.send("key-1", member=await things.new_member())
    assert first.json() != second.json()
    assert await things.scalar(KEYS) == 2


async def test_an_error_frees_the_key(things: Things) -> None:
    """And keeps what the service committed before raising, as without a key."""
    refused = await things.send("key-1", json={"ending": "refused"})
    assert problem(refused) == (409, "refused")
    assert (await things.scalar(EVENTS), await things.scalar(KEYS)) == (1, 0)
    # Not a replay: it runs, and with another body.
    assert (await things.send("key-1")).status_code == 201


async def test_invalid_input_frees_the_key(things: Things) -> None:
    invalid = await things.send("key-1", json={"ending": "?"})
    assert problem(invalid) == (422, "validation-error")
    assert await things.scalar(KEYS) == 0


@pytest.mark.parametrize(
    ("ending", "expected"),
    [("crash", (500, "internal-error")), ("unavailable", (503, "unavailable"))],
)
async def test_a_5xx_undoes_everything(
    things: Things, ending: str, expected: tuple[int, str]
) -> None:
    """The app retries it with the same key, so nothing may be left of the first try."""
    assert problem(await things.send("key-1", json={"ending": ending})) == expected
    assert (await things.scalar(EVENTS), await things.scalar(KEYS)) == (0, 0)


async def test_request_that_waits_too_long(things: Things, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(repository, "IN_PROGRESS_WAIT_SECONDS", 0.1)
    async with things.sessions() as first:
        await first.execute(
            text(
                "INSERT INTO idempotency_keys (user_id, key, request_hash, response_status)"
                " VALUES (:member, 'key-1', '', 0)"
            ),
            {"member": things.member.id},
        )
        waited = await things.send("key-1")
        assert problem(waited) == (503, "request-in-progress")
        assert waited.headers["Retry-After"] == "5"
        await first.rollback()
    assert (await things.send("key-1")).status_code == 201


async def test_the_wait_limit_does_not_reach_the_mutation(things: Things) -> None:
    engine = things.sessions.kw["bind"]
    async with (
        engine.connect() as connection,
        connection.begin(),
        things.sessions(bind=connection, join_transaction_mode="create_savepoint") as session,
    ):
        before = await session.scalar(text("SHOW lock_timeout"))
        keys = repository.IdempotencyRepository(session)
        assert await keys.reserve(things.member.id, "key-1", b"") is True
        assert await session.scalar(text("SHOW lock_timeout")) == before


async def test_keys_expire_after_24_hours(things: Things) -> None:
    first = await things.send("key-1")
    await things.execute(AGE.format("23 hours 59 minutes"))
    assert (await things.send("key-1")).json() == first.json()
    await things.execute(AGE.format("24 hours 1 minute"))
    # Before the purge runs, and for a different request.
    second = await things.send("key-1", json={"title": "Outro"})
    assert (second.status_code, REPLAYED_HEADER in second.headers) == (201, False)
    assert (await things.send("key-1", json={"title": "Outro"})).json() == second.json()


async def test_purge_removes_only_expired_keys(things: Things) -> None:
    await things.send("old")
    await things.execute(AGE.format("24 hours 1 minute"))
    await things.send("new")
    async with things.sessions.begin() as session:
        await purge_idempotency_keys(session)
    assert await things.scalar("SELECT string_agg(key, ',') FROM idempotency_keys") == "new"


@pytest.mark.parametrize("key", ["", "with space", "x" * 129])
async def test_malformed_keys_are_refused(things: Things, key: str) -> None:
    assert problem(await things.send(key)) == (422, "invalid-idempotency-key")


async def test_the_gate_comes_before_the_stored_answer(things: Things) -> None:
    assert (await things.send("key-1")).status_code == 201
    await things.execute("UPDATE users SET status = 'suspended', suspension_reason = 'coordinator'")
    assert problem(await things.send("key-1")) == (403, "member-not-approved")


async def test_sixty_mutations_a_minute_per_member(things: Things) -> None:
    for number in range(MEMBER_MUTATION_LIMIT):
        assert (await things.send(None, "DELETE", f"/{number}")).status_code == 204
    limited = await things.send("key-1", "DELETE", "/1")
    assert problem(limited) == (429, "rate-limited")
    assert limited.headers["Retry-After"] == "60"
    assert await things.scalar(KEYS) == 0  # The refused request did not use up its key.
    other = await things.new_member()
    assert (await things.send(None, "DELETE", "/1", member=other)).status_code == 204


async def test_a_member_behind_the_gate_uses_up_no_other_limit(things: Things) -> None:
    things.app.state.auth.limits.mutation = RateLimiter(limit=1)
    pending = await things.new_member(MemberStatus.PENDING)
    for _ in range(2):
        refused = await things.send(None, member=pending)
        assert problem(refused) == (403, "member-not-approved")
    assert (await things.send(None)).status_code == 201
