"""What coordinators and admins do in the console, on the real database with real commits."""

import asyncio
import re
import uuid
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.purge_ledger import DirectoryPurgeLedger
from app.core.system import audit
from app.modules.caronas.service import on_event_cancelled
from app.modules.events.service import EventCancelled
from app.modules.membership.models import (
    PENDING_LIFETIME,
    Member,
    MemberStatus,
    RefreshToken,
    Role,
    RoleNotAllowedError,
    TooManyAdminsError,
)
from app.modules.membership.service import DeletionTasks, MemberNotFoundError, create_first_admin
from app.personal_data import build_holders
from app.shared.ids import new_id
from app.worker.dead_letters import purge_discarded
from app.worker.subscriptions import build_registry
from tests.helpers.admin import Console, text_of
from tests.helpers.database import Database
from tests.helpers.events import make_event
from tests.helpers.server import access_token
from tests.helpers.settings import make_worker_settings

ADDRESSED: dict[str, Any] = {"birth_date": date(1984, 2, 29), "email": "x@example.com"}
PENDING, APPROVED = MemberStatus.PENDING, MemberStatus.APPROVED
REJECTED, SUSPENDED = MemberStatus.REJECTED, MemberStatus.SUSPENDED
PHONE = "+5521998877665"
PERSONAL: dict[str, Any] = {"name": "Joana Prado", "phone": PHONE, "email": "joana@example.com"}
LIVE_ADMIN = "SELECT count(*) FROM admin_sessions WHERE revoked_at IS NULL"
LIVE_APP = "SELECT count(*) FROM refresh_tokens WHERE revoked_at IS NULL"


async def suspended(console: Console, **values: Any) -> Any:
    return await console.member(status=SUSPENDED, suspension_reason="coordinator", **values)


# --- member lifecycle ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "before", "after", "action"),
    [
        ("approve", PENDING, APPROVED, "member_approved"),
        ("reject", PENDING, REJECTED, "member_rejected"),
        ("reset", REJECTED, PENDING, "member_reset"),
        ("suspend", APPROVED, SUSPENDED, "member_suspended"),
        ("reactivate", SUSPENDED, APPROVED, "member_reactivated"),
    ],
)
async def test_member_actions(
    console: Console, name: str, before: MemberStatus, after: MemberStatus, action: str
) -> None:
    coordinator, token = await console.operator()
    member = (
        await suspended(console, **PERSONAL)
        if before is SUSPENDED
        else await console.member(status=before, **PERSONAL)
    )
    response = await console.act(member, name, token)
    assert response.status_code == 303, text_of(response)
    assert response.headers["location"] == f"/admin/members/{member.id}?done={action}"
    assert (await console.reload(member)).status is after
    payload = {"before": {"status": before}, "after": {"status": after}}
    assert await console.audited() == [(action, coordinator.id, member.id, payload)]
    page = await console.get(f"/members/{member.id}?done={action}", token)
    assert "Feito:" in text_of(page)

    # Twice is a conflict, and only what happened is on record.
    assert (await console.act(member, name, token)).status_code == 409
    assert len(await console.audit()) == 1


async def test_a_reset_member_gets_the_whole_time_to_wait(console: Console) -> None:
    """Without a new `pending_since` the purge would delete the account at once."""
    _, token = await console.operator()
    old = console.clock.now() - 2 * PENDING_LIFETIME
    member = await console.member(status=REJECTED, pending_since=old)
    assert (await console.act(member, "reset", token)).status_code == 303
    tasks = DeletionTasks((), None, _NoLedger(), None, console.clock)
    async with console.server.sessions() as session:
        await tasks.purge_due_accounts(session)
    found = await console.reload(member)
    assert (found.status, found.pending_since) == (PENDING, console.clock.now())


async def purge(console: Console, directory: Path) -> None:
    tasks = DeletionTasks((), None, DirectoryPurgeLedger(directory), None, console.clock)
    async with console.server.sessions() as session:
        await tasks.purge_due_accounts(session)


async def test_a_reset_ends_the_year_and_a_new_rejection_starts_another(
    console: Console, tmp_path: Path
) -> None:
    coordinator = await console.member(Role.COORDINATOR)
    member = await console.member(status=PENDING)

    async def act(name: str) -> None:
        response = await console.act(member, name, await console.session(coordinator))
        assert response.status_code == 303

    await act("reject")
    assert (await console.reload(member)).rejected_at == console.clock.now()
    console.clock.advance(timedelta(days=364))
    await act("reset")
    assert (await console.reload(member)).rejected_at is None
    console.clock.advance(timedelta(days=2))
    await purge(console, tmp_path)
    assert (await console.reload(member)).status is PENDING

    await act("reject")
    console.clock.advance(timedelta(days=364, hours=23))
    await purge(console, tmp_path)
    assert (await console.reload(member)).status is REJECTED
    console.clock.advance(timedelta(hours=1))
    await purge(console, tmp_path)
    assert (await console.reload(member)).status is MemberStatus.PURGED


@pytest.mark.parametrize("first", ["reset", "purge"])
async def test_a_reset_racing_the_purge(console: Console, tmp_path: Path, first: str) -> None:
    """Whoever locks the member first wins, and the other one sees it."""
    coordinator = await console.member(Role.COORDINATOR)
    member = await console.member(status=REJECTED, **PERSONAL)
    console.clock.advance(timedelta(days=365))
    token = await console.session(coordinator)
    running: list[asyncio.Task[Any]] = []

    async def reset() -> Any:
        return await console.act(member, "reset", token)

    order = [reset, lambda: purge(console, tmp_path)]
    async with console.server.sessions.begin() as session:
        await session.execute(
            text("SELECT 1 FROM users WHERE id = :id FOR NO KEY UPDATE"), {"id": member.id}
        )
        for index, work in enumerate(order if first == "reset" else reversed(order), start=1):
            running.append(asyncio.create_task(work()))
            await console.server.until_blocked(index)
    results = await asyncio.gather(*running)
    found = await console.reload(member)
    entries = await DirectoryPurgeLedger(tmp_path).entries()
    if first == "reset":
        assert (results[0].status_code, found.status, entries) == (303, PENDING, [])
        assert (found.name, found.rejected_at) == (PERSONAL["name"], None)
    else:
        # The purge has several transactions: the reset may come between them, or after.
        assert results[1].status_code in (404, 409)
        assert (found.status, found.name) == (MemberStatus.PURGED, None)
        assert [entry.user_id for entry in entries] == [member.id]
        assert [entry.action for entry in await console.audit()] == ["apple_revocation"]


class _NoLedger:
    async def append(self, entry: object) -> None:
        raise AssertionError("nothing may be purged")

    async def entries(self) -> list[Any]:
        return []


@pytest.mark.parametrize("name", ["approve", "reject", "reset", "suspend", "reactivate", "delete"])
@pytest.mark.parametrize("role", [Role.COORDINATOR, Role.ADMIN])
async def test_nobody_acts_on_themselves(console: Console, name: str, role: Role) -> None:
    member, token = await console.operator(role)
    response = await console.act(member, name, token, verified="true")
    assert response.status_code == 403
    assert (await console.reload(member)).status is APPROVED


@pytest.mark.parametrize("name", ["role", "cohort", "revoke-sessions"])
async def test_admins_change_neither_their_role_nor_their_cohort(
    console: Console, name: str
) -> None:
    admin, token = await console.operator(Role.ADMIN)
    data = {"role": "coordinator", "is_test": "true"}
    assert (await console.act(admin, name, token, **data)).status_code == 403
    found = await console.reload(admin)
    assert (found.role, found.is_test) == (Role.ADMIN, False)


@pytest.mark.parametrize("role", [Role.COORDINATOR, Role.ADMIN])
async def test_coordinators_and_admins_answer_to_admins_only(console: Console, role: Role) -> None:
    peer = await console.member(role)
    _, coordinator = await console.operator()
    for name in ("suspend", "delete"):
        response = await console.act(peer, name, coordinator, verified="true")
        assert response.status_code == 403
    assert (await console.reload(peer)).status is APPROVED
    _, admin = await console.operator(Role.ADMIN)
    assert (await console.act(peer, "suspend", admin)).status_code == 303


async def test_the_cohorts_stay_apart(console: Console) -> None:
    real, fake = await console.member(**PERSONAL), await console.member(is_test=True)
    _, tester = await console.operator(is_test=True)
    _, coordinator = await console.operator()
    _, admin = await console.operator(Role.ADMIN)
    for member, token in ((real, tester), (fake, coordinator)):
        assert (await console.get(f"/members/{member.id}", token)).status_code == 404
        assert (await console.act(member, "suspend", token)).status_code == 403
        listed = await console.get("/members?status=approved", token)
        assert str(member.id) not in listed.text
    assert "Joana" not in (await console.post("/members/search", tester, {"text": "Joana"})).text
    assert (await console.get(f"/members/{fake.id}", admin)).status_code == 200
    assert (await console.get("/dead-letters", tester)).status_code == 404


async def test_a_test_admin_is_no_admin(console: Console) -> None:
    _, token = await console.operator(Role.ADMIN, is_test=True)
    member = await console.member()
    assert (await console.get("/audit", token)).status_code == 403
    assert (await console.act(member, "role", token, role="coordinator")).status_code == 403


# --- sessions end at once -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "data"),
    [
        ("suspend", {}),
        ("role", {"role": "member"}),
        ("delete", {"verified": "true"}),
        ("cohort", {"is_test": "true"}),
        ("revoke-sessions", {}),
    ],
)
async def test_losing_power_ends_every_session(
    console: Console, name: str, data: dict[str, str]
) -> None:
    coordinator, stolen = await console.operator()
    now = console.clock.now()
    await console.server.add(RefreshToken.issue(coordinator.id, new_id(), b"hash", now))
    _, admin = await console.operator(Role.ADMIN)
    assert (await console.get("/members", stolen)).status_code == 200
    assert (await console.act(coordinator, name, admin, **data)).status_code == 303
    assert (await console.get("/members", stolen)).status_code == 303
    assert await console.server.scalar(LIVE_ADMIN) == 1, "the admin's own"
    assert await console.server.scalar(LIVE_APP) == 0


async def test_only_sessions_of_coordinators_are_revoked(console: Console) -> None:
    _, admin = await console.operator(Role.ADMIN)
    assert (await console.act(await console.member(), "revoke-sessions", admin)).status_code == 409


# --- roles --------------------------------------------------------------------------------


async def test_role_grants_and_the_limit_of_3_admins(console: Console) -> None:
    admin, token = await console.operator(Role.ADMIN)
    second, third, fourth = [await console.member() for _ in range(3)]
    assert (await console.act(second, "role", token, role="admin")).status_code == 303
    assert (await console.act(third, "role", token, role="admin")).status_code == 303
    # A suspended admin still counts: a reactivation must not bring in a fourth.
    assert (await console.act(third, "suspend", token)).status_code == 303
    response = await console.act(fourth, "role", token, role="admin")
    assert (response.status_code, (await console.reload(fourth)).role) == (409, Role.MEMBER)
    assert (await console.act(third, "role", token, role="member")).status_code == 303
    assert (await console.act(fourth, "role", token, role="admin")).status_code == 303
    change = {"before": {"role": "member"}, "after": {"role": "admin"}}
    assert (await console.audited())[0] == ("role_changed", admin.id, second.id, change)


async def test_two_grants_at_once_do_not_make_4_admins(console: Console) -> None:
    (_, first), (_, second) = [await console.operator(Role.ADMIN) for _ in range(2)]
    one, other = await console.member(), await console.member()
    answers = await asyncio.gather(
        console.act(one, "role", first, role="admin"),
        console.act(other, "role", second, role="admin"),
    )
    assert sorted(answer.status_code for answer in answers) == [303, 409]
    assert await console.server.scalar("SELECT count(*) FROM users WHERE role = 'admin'") == 3


async def test_two_admins_demoting_each_other_leave_one(console: Console) -> None:
    (one, first), (other, second) = [await console.operator(Role.ADMIN) for _ in range(2)]
    answers = await asyncio.gather(
        console.act(other, "role", first, role="member"),
        console.act(one, "role", second, role="member"),
    )
    assert sorted(answer.status_code for answer in answers)[0] == 303
    assert await console.server.scalar("SELECT count(*) FROM users WHERE role = 'admin'") == 1


async def test_roles_are_for_approved_members(console: Console) -> None:
    _, token = await console.operator(Role.ADMIN)
    pending, fake = await console.member(status=PENDING), await console.member(is_test=True)
    assert (await console.act(pending, "role", token, role="coordinator")).status_code == 409
    assert (await console.act(fake, "role", token, role="admin")).status_code == 409
    assert (await console.act(fake, "role", token, role="coordinator")).status_code == 303
    assert (await console.act(fake, "role", token, role="owner")).status_code == 422


# --- test cohort --------------------------------------------------------------------------


async def drive(console: Console, event_id: uuid.UUID, driver: Member) -> None:
    async with console.server.sessions.begin() as session:
        await session.execute(
            text(
                "INSERT INTO ride_offers (id, event_id, driver_id, is_test, direction, seats_total,"
                " departure_at, vehicle_description, status, created_at) VALUES (uuidv7(), :event,"
                " :driver, false, 'to_event', 3, now(), 'Gol', 'open', now())"
            ),
            {"event": event_id, "driver": driver.id},
        )


async def test_the_cohort_changes_only_without_rides(console: Console) -> None:
    admin, token = await console.operator(Role.ADMIN)
    driver, free = await console.member(), await console.member()
    busy, empty = [make_event(console.clock.now(), admin.id) for _ in range(2)]
    await console.server.add(busy, empty)
    await drive(console, busy.id, driver)
    data = {"is_test": "true"}
    assert (await console.act(driver, "cohort", token, **data)).status_code == 409
    assert (await console.post(f"/events/{busy.id}/cohort", token, data)).status_code == 409
    assert await console.audit() == []
    assert (await console.act(free, "cohort", token, **data)).status_code == 303
    assert (await console.post(f"/events/{empty.id}/cohort", token, data)).status_code == 303
    assert not (await console.reload(driver)).is_test
    assert (await console.reload(free)).is_test
    change = {"before": {"is_test": False}, "after": {"is_test": True}}
    assert await console.audited() == [
        ("member_cohort_changed", admin.id, free.id, change),
        ("event_cohort_changed", admin.id, empty.id, change),
    ]


async def test_a_cohort_change_waits_for_a_ride_that_has_its_key(console: Console) -> None:
    """An `Idempotency-Key` holds `FOR KEY SHARE` on the member before the ride locks them."""
    _, token = await console.operator(Role.ADMIN)
    member = await console.member()
    one = {"id": member.id}
    async with console.server.sessions.begin() as session:
        await session.execute(text("SELECT 1 FROM users WHERE id = :id FOR KEY SHARE"), one)
        running = asyncio.create_task(console.act(member, "cohort", token, is_test="true"))
        await console.server.until_blocked()
        await session.execute(text("SELECT 1 FROM users WHERE id = :id FOR NO KEY UPDATE"), one)
    assert (await running).status_code == 303
    assert (await console.reload(member)).is_test


async def test_a_ride_during_a_cohort_change_finds_no_event(console: Console) -> None:
    member = await console.member()
    event = make_event(console.clock.now(), member.id)
    await console.server.add(event)
    offer = {
        "departure_at": (event.starts_at - timedelta(minutes=30)).isoformat(),
        "direction": "to_event",
        "seats_total": 3,
        "vehicle_description": "Gol prata",
        "origin_point": {"lat": -10.5, "lng": -50.25},
    }
    async with console.server.sessions.begin() as session:
        await session.execute(
            text("UPDATE users SET is_test = true WHERE id = :id"), {"id": member.id}
        )
        running = asyncio.create_task(
            console.client.post(
                f"/api/v1/events/{event.id}/offers",
                json=offer,
                headers={"Authorization": f"Bearer {access_token(console.app, member)}"},
            )
        )
        await console.server.until_blocked()
    response = await running
    assert (response.status_code, response.json()["type"]) == (404, "event-not-found"), (
        response.text
    )


async def test_an_admin_does_not_become_a_test_account(console: Console) -> None:
    _, token = await console.operator(Role.ADMIN)
    other = await console.member(Role.ADMIN)
    assert (await console.act(other, "cohort", token, is_test="true")).status_code == 409


# --- what is on screen --------------------------------------------------------------------


async def test_personal_data_is_shown_only_for_the_decision(console: Console) -> None:
    _, token = await console.operator()
    member = await console.member(status=PENDING, birth_date=date(1984, 2, 29), **PERSONAL)
    path = f"/members/{member.id}"
    shown = text_of(await console.get(path, token))
    for value in ("Joana Prado", PHONE, "29/02/1984", "joana@example.com"):
        assert value in shown
    listed = (await console.get("/members", token)).text
    assert "Joana Prado" in listed
    assert PHONE not in listed

    await console.act(member, "approve", token)
    shown = text_of(await console.get(path, token))
    assert PHONE in shown
    assert "1984" not in shown
    assert "joana@example.com" not in shown
    # To check a request that came by phone, they are needed again.
    assert "29/02/1984" in text_of(await console.get(f"{path}/deletion", token))


async def test_who_sees_the_deletion_page(console: Console) -> None:
    """It shows a birth date and an email, so only who may start the deletion gets it."""
    me, token = await console.operator()
    _, admin = await console.operator(Role.ADMIN)
    peer = await console.member(Role.COORDINATOR, **ADDRESSED)
    leaving = await console.member(**ADDRESSED)
    assert (await console.get(f"/members/{peer.id}/deletion", admin)).status_code == 200
    await console.act(leaving, "delete", admin, verified="true")
    for member, status in ((peer, 403), (me, 403), (leaving, 409)):
        page = await console.get(f"/members/{member.id}/deletion", token)
        assert page.status_code == status
        assert "29/02/1984" not in page.text


async def test_a_repeated_phone_is_a_warning(console: Console) -> None:
    _, token = await console.operator()
    first = await console.member(status=REJECTED, **PERSONAL)
    second = await console.member(status=PENDING, name="J. Prado", phone=PHONE)
    other = await console.member(status=PENDING)
    page = await console.get(f"/members/{second.id}", token)
    assert "outra conta usa o mesmo telefone" in text_of(page)
    assert f"/admin/members/{first.id}" in page.text
    assert "outra conta" not in text_of(await console.get(f"/members/{other.id}", token))
    assert text_of(await console.get("/members", token)).count("Telefone repetido") == 1


async def test_names_are_escaped(console: Console) -> None:
    _, token = await console.operator()
    await console.member(status=PENDING, name="<script>x</script>")
    page = await console.get("/members", token)
    assert "<script>" not in page.text
    assert "&lt;script&gt;" in page.text


async def test_search_and_pages(console: Console, monkeypatch: pytest.MonkeyPatch) -> None:
    _, token = await console.operator()
    joana = await console.member(**PERSONAL)
    for words in ("joana", "PRADO", "99887"):
        page = await console.post("/members/search", token, {"text": words})
        assert str(joana.id) in page.text, words
    for words in ("%", "_", " ", "nobody", "\0", "nobody\0"):
        page = await console.post("/members/search", token, {"text": words})
        assert "Ninguém nesta lista" in text_of(page), words

    monkeypatch.setattr("app.admin.views.PAGE_SIZE", 2)
    waiting = {str((await console.member(status=PENDING)).id) for _ in range(5)}
    seen: list[str] = []
    path: str | None = "/members?status=pending"
    while path:
        html = (await console.get(path, token)).text
        seen += re.findall(r'<td>\s*<a href="/admin/members/([0-9a-f-]+)"', html)
        more = re.search(r'href="(\?cursor=[^"]+)"', html)
        path = f"/members{more[1].replace('&amp;', '&')}" if more else None
    assert (len(seen), set(seen)) == (5, waiting)
    assert (await console.get("/members?cursor=x", token)).status_code == 422
    assert (await console.get("/members?status=purged", token)).status_code == 200


@pytest.mark.parametrize("path", ["/members/{}", "/members/{}/deletion", "/events/{}", "/x"])
async def test_unknown_records(console: Console, path: str) -> None:
    _, token = await console.operator()
    assert (await console.get(path.format(new_id()), token)).status_code == 404


# --- deletion on request ------------------------------------------------------------------


async def test_deletion_for_someone_who_cannot_sign_in(console: Console) -> None:
    coordinator, token = await console.operator()
    member = await console.member(**PERSONAL)
    unverified = await console.act(member, "delete", token)
    assert unverified.headers["location"] == f"/admin/members/{member.id}/deletion"
    assert (await console.reload(member)).status is APPROVED

    assert (await console.act(member, "delete", token, verified="true")).status_code == 303
    found = await console.reload(member)
    assert found.status is MemberStatus.DELETION_REQUESTED
    assert found.purge_due_at == console.clock.now() + timedelta(days=30)
    assert await console.server.scalar("SELECT count(*) FROM pgmq.q_jobs") == 1
    steps = "SELECT string_agg(step, ' ' ORDER BY step) FROM deletion_steps"
    assert await console.server.scalar(steps) == "caronas membership.apple membership.sessions"
    ((action, actor, target, payload),) = await console.audited()
    assert (action, actor, target) == ("member_deletion_requested", coordinator.id, member.id)
    assert payload["after"] == {"status": "deletion_requested"}
    assert (await console.act(member, "delete", token, verified="true")).status_code == 409


# --- events -------------------------------------------------------------------------------

FORM = {
    "title": "Culto de Domingo",
    "description": "Primeira linha\r\nSegunda linha",
    "venue_name": "Templo",
    "lat": "-10,5",
    "lng": "-50.25",
}


def times(console: Console) -> dict[str, str]:
    day = (console.clock.now() + timedelta(days=3)).date()
    return {"starts_at": f"{day}T19:00", "ends_at": f"{day}T21:00"}


async def test_create_list_and_edit_an_event(console: Console) -> None:
    coordinator, token = await console.operator()
    form = FORM | times(console)
    created = await console.post("/events/new", token, form)
    assert created.headers["location"] == "/admin/events?done=event_created", text_of(created)
    row = "SELECT id FROM church_events"
    event_id: uuid.UUID = await console.server.scalar(row)
    hour = "SELECT extract(hour FROM starts_at AT TIME ZONE 'America/Sao_Paulo') FROM church_events"
    assert await console.server.scalar(hour) == 19
    assert "Culto de Domingo" in (await console.get("/events", token)).text
    page = await console.get(f"/events/{event_id}", token)
    assert f'value="{form["starts_at"]}"' in page.text

    edited = await console.post(f"/events/{event_id}", token, form | {"title": "Vigília"})
    assert edited.status_code == 303, text_of(edited)
    assert await console.server.scalar("SELECT title FROM church_events") == "Vigília"
    assert await console.audited() == [
        ("event_created", coordinator.id, event_id, {}),
        ("event_edited", coordinator.id, event_id, {"fields": ["title"]}),
    ]


@pytest.mark.parametrize(
    ("change", "status"),
    [
        ({"title": " "}, 422),
        ({"lat": "91"}, 422),
        ({"lat": "north"}, 422),
        ({"starts_at": "tomorrow"}, 422),
        ({"starts_at": "2020-01-01T10:00"}, 422),
        ({"is_test": "true"}, 403),
    ],
)
async def test_refused_events_keep_what_was_typed(
    console: Console, change: dict[str, str], status: int
) -> None:
    """A coordinator cannot create a test event: only an admin can."""
    _, token = await console.operator()
    form = FORM | times(console) | {"venue_name": "Salão Azul"} | change
    response = await console.post("/events/new", token, form)
    assert (response.status_code, "Salão Azul" in response.text) == (status, True)
    assert await console.server.scalar("SELECT count(*) FROM church_events") == 0
    assert await console.audit() == []


async def test_a_running_event_keeps_its_times_and_an_ended_one_is_closed(console: Console) -> None:
    coordinator, token = await console.operator()
    now, hour = console.clock.now(), timedelta(hours=1)
    # With seconds, which the form does not show: they must not count as a change.
    running = make_event(now, coordinator.id, starts_in=-hour + timedelta(seconds=7))
    ended = make_event(now, coordinator.id, starts_in=-3 * hour)
    await console.server.add(running, ended)
    for event, status in ((running, 303), (ended, 409)):
        html = (await console.get(f"/events/{event.id}", token)).text
        typed = dict(re.findall(r'name="(starts_at|ends_at)"[^>]*value="([^"]*)"', html))
        response = await console.post(f"/events/{event.id}", token, FORM | typed)
        assert response.status_code == status, text_of(response)


async def test_cancelling_an_event_ends_its_rides(console: Console) -> None:
    coordinator, token = await console.operator()
    event = make_event(console.clock.now(), coordinator.id)
    await console.server.add(event)
    await drive(console, event.id, await console.member())
    path, live = f"/events/{event.id}/cancel", "SELECT count(*) FROM event_commitments"
    unconfirmed = await console.post(path, token)
    assert unconfirmed.headers["location"] == f"/admin/events/{event.id}"
    assert await console.audit() == []

    done = await console.post(path, token, {"confirmed": "true"})
    assert done.headers["location"] == f"/admin/events/{event.id}?done=event_cancelled"
    assert await console.audited() == [("event_cancelled", coordinator.id, event.id, {})]
    assert await console.server.scalar(live) == 1
    # The worker does the rest.
    async with console.server.sessions.begin() as session:
        message = await session.scalar(text("SELECT message FROM pgmq.q_domain_events"))
        async with httpx.AsyncClient() as http:
            found, (handler,) = build_registry(make_worker_settings(), http).resolve(message)
        assert isinstance(found, EventCancelled)
        await on_event_cancelled(session, found)
        assert handler is not None
    assert await console.server.scalar(live) == 0
    assert await console.server.scalar("SELECT status::text FROM ride_offers") == "cancelled"
    assert (await console.post(path, token, {"confirmed": "true"})).status_code == 409


async def test_cancelling_is_offered_until_the_event_ends(console: Console) -> None:
    coordinator, token = await console.operator()
    event = make_event(console.clock.now(), coordinator.id)
    await console.server.add(event)
    for ended in (False, True):
        page = await console.get(f"/events/{event.id}", token)
        assert ("Cancelar o evento" in page.text) is not ended
        console.clock.current = event.ends_at
        token = await console.session(coordinator)


# --- dead letters -------------------------------------------------------------------------


async def dead_letter(console: Console, body: str) -> int:
    async with console.server.sessions.begin() as session:
        number = await session.scalar(
            text(
                "SELECT pgmq.send('jobs_dlq', CAST(:body AS jsonb),"
                """ CAST('{"last_error": "app.SomeError", "read_ct": 6}' AS jsonb))"""
            ),
            {"body": body},
        )
    assert isinstance(number, int)
    return number


async def test_replay_and_discard(console: Console) -> None:
    coordinator, token = await console.operator()
    event_id = new_id()
    body = f'{{"type": "DoIt", "data": {{"event_id": "{event_id}"}}}}'
    first, second = await dead_letter(console, body), await dead_letter(console, "null")
    shown = text_of(await console.get("/dead-letters", token))
    assert "app.SomeError" in shown
    assert str(event_id) in shown

    assert (await console.post(f"/dead-letters/jobs_dlq/{first}/replay", token)).status_code == 303
    assert (await console.post(f"/dead-letters/jobs_dlq/{second}/discard", token)).is_redirect
    assert await console.server.scalar("SELECT count(*) FROM pgmq.q_jobs_dlq") == 0
    async with console.server.sessions() as session:
        sent = await session.scalar(text("SELECT message FROM pgmq.q_jobs"))
    assert sent == {"type": "DoIt", "data": {"event_id": str(event_id)}}
    assert await console.server.scalar("SELECT read_ct FROM pgmq.q_jobs") == 0
    assert await console.server.scalar("SELECT msg_id FROM pgmq.a_jobs_dlq") == second
    queue = {"queue": "jobs_dlq"}
    assert await console.audited() == [
        (
            "dead_letter_replayed",
            coordinator.id,
            event_id,
            {"before": queue | {"message_number": first}},
        ),
        (
            "dead_letter_discarded",
            coordinator.id,
            None,
            {"before": queue | {"message_number": second}},
        ),
    ]
    for name in ("replay", "discard"):
        huge = await console.post(f"/dead-letters/jobs_dlq/{2**70}/{name}", token)
        assert huge.status_code == 404
        again = await console.post(f"/dead-letters/jobs_dlq/{first}/{name}", token)
        assert again.status_code == 404


@pytest.mark.parametrize("queue", ["jobs", "domain_events", "nothing"])
async def test_live_queues_are_out_of_reach(console: Console, queue: str) -> None:
    _, token = await console.operator()
    await console.server.execute("SELECT pgmq.send('jobs', '{}'::jsonb)")
    for name in ("replay", "discard"):
        response = await console.post(f"/dead-letters/{queue}/1/{name}", token)
        assert response.status_code == 404
    assert await console.server.scalar("SELECT count(*) FROM pgmq.q_jobs") == 1


async def test_two_replays_at_once_send_one_message(console: Console) -> None:
    _, token = await console.operator()
    number = await dead_letter(console, "{}")
    path = f"/dead-letters/jobs_dlq/{number}/replay"
    answers = await asyncio.gather(*(console.post(path, token) for _ in range(2)))
    assert sorted(answer.status_code for answer in answers) == [303, 404]
    assert await console.server.scalar("SELECT count(*) FROM pgmq.q_jobs") == 1


# --- audit log ----------------------------------------------------------------------------


async def test_the_audit_log_page_and_where_an_action_came_from(console: Console) -> None:
    admin, token = await console.operator(Role.ADMIN)
    member = await console.member(status=PENDING, **PERSONAL)
    path = f"/members/{member.id}/approve"
    await console.post(path, token, None, **{"User-Agent": "Browser/1.0 \t" + "x" * 500})
    (entry,) = await console.audit()
    assert (entry.ip, entry.created_at) == ("127.0.0.1", console.clock.now())
    assert entry.user_agent is not None
    assert (entry.user_agent[:12], len(entry.user_agent)) == ("Browser/1.0 ", 200)
    shown = text_of(await console.get("/audit", token))
    for words in ("Aprovou um membro", str(admin.id), str(member.id), "127.0.0.1"):
        assert words in shown
    for value in PERSONAL.values():
        assert value not in shown


async def test_an_action_that_cannot_be_audited_does_not_happen(
    console: Console, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, token = await console.operator()
    member = await console.member(status=PENDING)

    def fail(_change: object) -> dict[str, Any]:
        raise audit.UnsafeAuditValueError("planted")

    monkeypatch.setattr(audit, "to_payload", fail)
    with pytest.raises(audit.UnsafeAuditValueError):
        await console.act(member, "approve", token)
    assert (await console.reload(member)).status is PENDING


async def test_the_app_cannot_rewrite_the_audit_log(database: Database) -> None:
    app = create_async_engine(database.url("carona_app"))
    async with app.connect() as connection:
        with pytest.raises(Exception, match="permission denied"):
            await connection.execute(text("UPDATE admin_audit_log SET action = 'x'"))
    await app.dispose()


# --- retention and export -----------------------------------------------------------------


async def test_what_is_kept_and_for_how_long(console: Console, database: Database) -> None:
    _, token = await console.operator()
    numbers = [await dead_letter(console, "{}") for _ in range(2)]
    for number in numbers:
        await console.post(f"/dead-letters/jobs_dlq/{number}/discard", token)
    old, recent = await console.audit()
    now = datetime.now(UTC)
    owner = create_async_engine(database.url("postgres"))
    async with owner.begin() as connection:
        for days, archive_days, entry, number in ((366, 91, old, 0), (364, 89, recent, 1)):
            await connection.execute(
                text("UPDATE admin_audit_log SET created_at = :at WHERE id = :id"),
                {"at": now - timedelta(days=days), "id": entry.id},
            )
            await connection.execute(
                text("UPDATE pgmq.a_jobs_dlq SET archived_at = :at WHERE msg_id = :id"),
                {"at": now - timedelta(days=archive_days), "id": numbers[number]},
            )
    await owner.dispose()
    async with console.server.sessions.begin() as session:
        await audit.purge_old_entries(session)
        await purge_discarded(session)
    assert [entry.id for entry in await console.audit()] == [recent.id]
    assert await console.server.scalar("SELECT msg_id FROM pgmq.a_jobs_dlq") == numbers[1]


async def test_the_export_and_the_purge_of_a_coordinator(console: Console) -> None:
    coordinator, token = await console.operator()
    member = await console.member(status=PENDING)
    await console.act(member, "approve", token)
    await console.post("/events/new", token, FORM | times(console))
    async with console.server.sessions.begin() as session:
        exported = {h.name: await h.export(session, coordinator.id) for h in build_holders()}
        theirs = {h.name: await h.export(session, member.id) for h in build_holders()}
    assert len(exported["admin_sessions"]["sessions"]) == 1
    actions = exported["admin_actions"]["actions"]
    assert [(a["action"], a["ip"]) for a in actions] == [
        ("member_approved", "127.0.0.1"),
        ("event_created", "127.0.0.1"),
    ]
    assert "Culto de Domingo" in str(exported["events"])
    # The member learns what happened to the account, not who did it.
    assert "member_approved" in str(theirs["admin_actions"])
    assert str(coordinator.id) not in str(theirs)

    for _ in range(2):  # Every hook can run again.
        async with console.server.sessions.begin() as session:
            for holder in build_holders():
                await holder.purge(session, coordinator.id)
    assert {(e.actor_id, e.ip, e.user_agent) for e in await console.audit()} == {
        (coordinator.id, None, None)
    }
    assert await console.server.scalar("SELECT count(*) FROM admin_sessions") == 0


# --- the first admin ----------------------------------------------------------------------


async def test_the_first_admin(console: Console) -> None:
    member = await console.member(status=PENDING, phone=PHONE)
    other = await console.member()

    async def create(member_id: uuid.UUID | None = None, phone: str | None = None) -> uuid.UUID:
        async with console.server.sessions() as session:
            return await create_first_admin(
                session, console.clock, member_id=member_id, phone=phone
            )

    with pytest.raises(MemberNotFoundError):
        await create(phone="+5511900000001")
    assert await create(phone=PHONE) == member.id
    found = await console.reload(member)
    assert (found.role, found.status) == (Role.ADMIN, APPROVED)
    change = {"before": {"role": "member"}, "after": {"role": "admin"}}
    assert await console.audited() == [("first_admin_created", None, member.id, change)]
    with pytest.raises(TooManyAdminsError):
        await create(other.id)

    # The only admin was suspended: this is the way back in.
    await console.server.execute(
        "UPDATE users SET status = 'suspended', suspension_reason = 'coordinator'"
        " WHERE role = 'admin'"
    )
    assert await create(other.id) == other.id


async def test_the_first_admin_is_not_chosen_by_a_shared_phone(console: Console) -> None:
    for _ in range(2):
        await console.member(phone=PHONE)
    async with console.server.sessions() as session:
        with pytest.raises(RoleNotAllowedError):
            await create_first_admin(session, console.clock, member_id=None, phone=PHONE)
