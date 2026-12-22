"""What the admin console causes, from the click to the phone: every action commits its
message with its audit entry, and the worker has a handler for it."""

import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest

from app.core.system import audit
from app.modules.membership.models import MemberStatus, Role
from tests.helpers.admin import Console, text_of
from tests.helpers.notices import MINUTE, Notices

QUEUED = "SELECT count(*) FROM pgmq.q_domain_events"
PLACE = {"venue_name": "Templo de Teste", "lat": "-10.5", "lng": "-50.25"}
TITLES = {"title": "Culto", "description": "", "is_test": "false"}


@pytest.fixture
async def notices(console: Console) -> Notices:
    """At noon in Sao Paulo, so that announcements do not wait for the morning."""
    tomorrow = console.clock.now() + timedelta(days=1)
    console.clock.current = tomorrow.replace(hour=15, minute=0)
    return Notices(console.server, console.clock)


def event_form(console: Console, **changes: str) -> dict[str, str]:
    day = (console.clock.now() + timedelta(days=3)).date()
    times = {"starts_at": f"{day}T19:00", "ends_at": f"{day}T21:00"}
    return PLACE | TITLES | times | changes


async def done(response: Any) -> None:
    assert response.status_code == 303, text_of(response)


async def announce(notices: Notices) -> None:
    await notices.deliver()
    await notices.run(notices.tasks.release_waiting)


async def create(console: Console, token: str, **changes: str) -> uuid.UUID:
    await done(await console.post("/events/new", token, event_form(console, **changes)))
    event_id = await console.server.scalar("SELECT max(id::text)::uuid FROM church_events")
    assert isinstance(event_id, uuid.UUID)
    return event_id


# --- members -----------------------------------------------------------------------------


async def test_every_rejection_is_told(console: Console, notices: Notices) -> None:
    _, token = await console.operator()
    member = await console.member(status=MemberStatus.PENDING)
    await notices.phone(member)
    for told in (1, 2):
        await done(await console.act(member, "reject", token))
        for again in (False, True):
            await notices.deliver(again=again)
            assert notices.pushed() == [(str(member.id), "Cadastro analisado")] * told
        await done(await console.act(member, "reset", token))
        await notices.deliver()
    assert len(await notices.inbox_items()) == 2


async def test_a_rejection_that_was_taken_back_is_not_told(
    console: Console, notices: Notices
) -> None:
    _, token = await console.operator()
    member = await console.member(status=MemberStatus.PENDING)
    await notices.phone(member)
    await done(await console.act(member, "reject", token))
    await done(await console.act(member, "reset", token))
    await notices.deliver()
    assert notices.push.messages == []


async def test_an_approval_is_told(console: Console, notices: Notices) -> None:
    _, token = await console.operator()
    member = await console.member(status=MemberStatus.PENDING)
    await notices.phone(member)
    await done(await console.act(member, "approve", token))
    await notices.deliver()
    assert notices.pushed() == [(str(member.id), "Cadastro aprovado")]


async def test_a_role_grant_is_told_to_the_other_admins(console: Console, notices: Notices) -> None:
    admin, token = await console.operator(Role.ADMIN)
    other, member = await console.member(Role.ADMIN), await console.member()
    coordinator = await console.member(Role.COORDINATOR)
    for person in (admin, other, member, coordinator):
        await notices.phone(person)
    for role in ("coordinator", "admin"):
        await done(await console.act(member, "role", token, role=role))
        for again in (False, True):
            await notices.deliver(again=again)
    expected = [(str(other.id), "Nova permissão concedida")] * 2
    assert notices.pushed() == expected
    assert notices.push.messages[0].data["ref_type"] == "admin"
    assert notices.push.messages[0].data["ref_id"] == str(member.id)
    # Losing a role is no grant.
    for role in ("coordinator", "member"):
        await done(await console.act(member, "role", token, role=role))
    await notices.deliver()
    assert notices.pushed() == expected


async def test_a_grant_is_told_even_if_it_was_taken_back(
    console: Console, notices: Notices
) -> None:
    _, token = await console.operator(Role.ADMIN)
    other, member = await console.member(Role.ADMIN), await console.member()
    await notices.phone(other)
    await done(await console.act(member, "role", token, role="coordinator"))
    await done(await console.act(member, "role", token, role="member"))
    await notices.deliver()
    assert notices.pushed() == [(str(other.id), "Nova permissão concedida")]


async def test_a_role_of_a_test_account_is_not_told(console: Console, notices: Notices) -> None:
    _, token = await console.operator(Role.ADMIN)
    await notices.phone(await console.member(Role.ADMIN))
    tester = await console.member(is_test=True)
    await done(await console.act(tester, "role", token, role="coordinator"))
    await notices.deliver()
    assert notices.push.messages == []


async def test_a_role_is_told_when_a_test_account_becomes_real(
    console: Console, notices: Notices
) -> None:
    """Otherwise a detour through the test cohort would hide a grant from the other admins."""
    _, token = await console.operator(Role.ADMIN)
    other = await console.member(Role.ADMIN)
    await notices.phone(other)
    tester, plain = await console.member(is_test=True), await console.member(is_test=True)
    await done(await console.act(tester, "role", token, role="coordinator"))
    await notices.deliver()
    for member in (tester, plain):
        for is_test in ("false", "false"):
            await done(await console.act(member, "cohort", token, is_test=is_test))
    await notices.deliver()
    expected = [(str(other.id), "Nova permissão concedida")]
    assert notices.pushed() == expected
    assert notices.push.messages[0].data["ref_id"] == str(tester.id)
    await done(await console.act(tester, "cohort", token, is_test="true"))
    await notices.deliver()
    assert notices.pushed() == expected


async def test_a_refused_grant_tells_nobody(console: Console, notices: Notices) -> None:
    _, token = await console.operator(Role.ADMIN)
    for _ in range(2):
        await console.member(Role.ADMIN)
    response = await console.act(await console.member(), "role", token, role="admin")
    assert response.status_code == 409
    assert await console.server.scalar(QUEUED) == 0


@pytest.mark.parametrize("name", ["reject", "role"])
async def test_no_audit_entry_no_message(
    console: Console, notices: Notices, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    """The change, its entry and its message are one transaction."""
    _, token = await console.operator(Role.ADMIN)
    before = MemberStatus.PENDING if name == "reject" else MemberStatus.APPROVED
    member = await console.member(status=before)
    monkeypatch.setattr(audit, "_VALUE_NAMES", frozenset())
    with pytest.raises((audit.UnsafeAuditValueError, httpx.HTTPError)):
        (await console.act(member, name, token, role="coordinator")).raise_for_status()
    found = await console.reload(member)
    assert (found.status, found.role) == (before, Role.MEMBER)
    assert (await console.audit(), await console.server.scalar(QUEUED)) == ([], 0)


# --- church events -----------------------------------------------------------------------


async def test_create_reschedule_and_cancel(console: Console, notices: Notices) -> None:
    _, token = await console.operator()
    member, driver = await console.member(), await console.member()
    event_id = await create(console, token)
    for person in (member, driver):
        await notices.phone(person)
    for _ in range(2):
        await announce(notices)
        assert notices.pushed() == sorted(
            (str(person.id), "Novo evento") for person in (member, driver)
        )
    notices.push.messages.clear()

    await console.drive(event_id, driver)
    edited = event_form(console, title="Vigilia")
    await done(await console.post(f"/events/{event_id}", token, edited))
    await announce(notices)
    assert notices.push.messages == [], "a new title is no news"
    later = edited | {"starts_at": edited["starts_at"].replace("19:00", "20:00")}
    await done(await console.post(f"/events/{event_id}", token, later))
    await announce(notices)
    assert notices.pushed() == [(str(driver.id), "Evento remarcado")]
    notices.push.messages.clear()

    await done(await console.post(f"/events/{event_id}/cancel", token, {"confirmed": "true"}))
    await announce(notices)
    assert notices.pushed() == [(str(driver.id), "Evento cancelado")]
    assert {kind for _, kind, _ in await notices.inbox()} == {
        "event_rescheduled",
        "event_cancelled",
    }


async def move(console: Console, event_id: uuid.UUID, token: str, *, is_test: bool) -> None:
    data = {"is_test": str(is_test).lower()}
    await done(await console.post(f"/events/{event_id}/cohort", token, data))


async def test_a_moved_event_is_announced_once_to_who_can_see_it(
    console: Console, notices: Notices
) -> None:
    _, token = await console.operator(Role.ADMIN)
    real, tester = await console.member(), await console.member(is_test=True)
    for person in (real, tester):
        await notices.phone(person)
    event_id = await create(console, token, is_test="true")
    await announce(notices)
    assert notices.pushed() == [(str(tester.id), "Novo evento")]
    # Back and forth, and the same place twice.
    for is_test in (False, False, True, False):
        await move(console, event_id, token, is_test=is_test)
        await announce(notices)
    told = sorted((str(person.id), "Novo evento") for person in (real, tester))
    assert notices.pushed() == told


async def test_an_event_moved_away_is_not_announced_to_the_old_cohort(
    console: Console, notices: Notices
) -> None:
    """Announcements wait at night. The event may be gone by the morning, and come back."""
    _, token = await console.operator(Role.ADMIN)
    real = await console.member()
    await notices.phone(real)
    event_id = await create(console, token)
    await notices.deliver()
    assert await notices.waiting() != []
    await move(console, event_id, token, is_test=True)
    await announce(notices)
    assert (notices.push.messages, await notices.waiting()) == ([], [])
    await move(console, event_id, token, is_test=False)
    await announce(notices)
    assert notices.pushed() == [(str(real.id), "Novo evento")]


async def test_no_audit_entry_no_move(
    console: Console, notices: Notices, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, token = await console.operator(Role.ADMIN)
    event_id = await create(console, token, is_test="true")
    coordinator = await console.member(Role.COORDINATOR, is_test=True)
    before = (await console.audited(), await console.server.scalar(QUEUED))
    monkeypatch.setattr(audit, "_VALUE_NAMES", frozenset())
    for path in (f"/events/{event_id}/cohort", f"/members/{coordinator.id}/cohort"):
        with pytest.raises((audit.UnsafeAuditValueError, httpx.HTTPError)):
            (await console.post(path, token, {"is_test": "false"})).raise_for_status()
    assert (await console.reload(coordinator)).is_test
    assert (await console.audited(), await console.server.scalar(QUEUED)) == before


async def test_a_closed_event_moves_in_silence(console: Console, notices: Notices) -> None:
    _, token = await console.operator(Role.ADMIN)
    event_id = await create(console, token, is_test="true")
    await done(await console.post(f"/events/{event_id}/cancel", token, {"confirmed": "true"}))
    before = await console.server.scalar(QUEUED)
    await move(console, event_id, token, is_test=False)
    assert await console.server.scalar(QUEUED) == before


async def test_a_move_right_after_the_creation_is_one_announcement(
    console: Console, notices: Notices
) -> None:
    """Both messages are handled when the event is already in its new cohort."""
    _, token = await console.operator(Role.ADMIN)
    real = await console.member()
    await notices.phone(real)
    event_id = await create(console, token, is_test="true")
    await move(console, event_id, token, is_test=False)
    for _ in range(2):
        await announce(notices)
        notices.clock.advance(MINUTE)
    assert notices.pushed() == [(str(real.id), "Novo evento")]
