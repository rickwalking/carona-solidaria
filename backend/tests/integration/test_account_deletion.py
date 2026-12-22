"""Deletion, restore, purge, export and Apple's notifications on the real database."""

import asyncio
import json
import logging
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta, tzinfo
from pathlib import Path
from typing import Any, Self, cast

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.access_tokens import AccessClaims
from app.core.identity import APPLE_REVOKE_URL, Provider
from app.core.purge_ledger import DirectoryPurgeLedger, PurgeEntry, PurgeLedgerError
from app.core.rate_limit import MEMBER_MUTATION_LIMIT
from app.core.system.models import AuditEntry
from app.modules.membership.models import (
    DeletionStep,
    Identity,
    Member,
    MemberBlock,
    MemberReport,
    MemberStatus,
    ReportReason,
    ReportStatus,
    Role,
    StepStatus,
    SuspensionReason,
)
from app.modules.membership.service import (
    APPLE_STEP,
    SAFETY_DATA,
    SESSIONS_STEP,
    CheckReturningMember,
    ContinueDeletion,
    DeletionTasks,
    PersonalData,
    PurgeFailedError,
    forget_old_reports,
    hash_subject,
)
from tests.helpers.api import NO_CONTENT, ONBOARDING, Api, problem
from tests.helpers.membership import make_member
from tests.helpers.personal_data import RecordingHolder
from tests.helpers.providers import apple_notification, unreachable

DAY = timedelta(days=1)
PEPPER = SecretStr("p" * 32)
DELETION_REQUESTED = MemberStatus.DELETION_REQUESTED


class BrokenLedger(DirectoryPurgeLedger):
    async def append(self, entry: PurgeEntry) -> None:
        raise PurgeLedgerError


class World:
    """The API and the worker's tasks on the same session, clock, providers and holders."""

    def __init__(self, api: Api, directory: Path) -> None:
        self.api, self.session, self.clock = api, api.session, api.clock
        self.holder = RecordingHolder()
        self.holders: Sequence[PersonalData] = (self.holder.data,)
        api.app.state.personal_data = self.holders
        self.ledger = DirectoryPurgeLedger(directory)

    def tasks(self, ledger: DirectoryPurgeLedger | None = None) -> DeletionTasks:
        apple = self.api.app.state.auth.apple
        return DeletionTasks(self.holders, apple, ledger or self.ledger, PEPPER, self.clock)

    async def approved_with_apple(self) -> tuple[dict[str, Any], uuid.UUID]:
        session = await self.api.apple_sign_in()
        token = session["access_token"]
        response = await self.api.call("POST", "/auth/onboarding", token, ONBOARDING)
        assert response.status_code == 200
        member = await self.api.member(session)
        member.status = MemberStatus.APPROVED
        await self.session.commit()
        return session, member.id

    async def delete(self, session: dict[str, Any]) -> None:
        response = await self.api.call("DELETE", "/me", session["access_token"])
        assert response.status_code == NO_CONTENT, response.text

    async def me(self, session: dict[str, Any]) -> dict[str, Any]:
        response = await self.api.call("GET", "/me", session["access_token"])
        assert response.status_code == 200
        body: dict[str, Any] = response.json()
        return body

    async def member(self, member_id: uuid.UUID) -> Member:
        member = await self.session.get(Member, member_id, populate_existing=True)
        assert member is not None
        return member

    async def steps(self, member_id: uuid.UUID) -> dict[str, tuple[StepStatus, int]]:
        rows = await self.session.scalars(
            select(DeletionStep)
            .where(DeletionStep.member_id == member_id)
            .execution_options(populate_existing=True)
        )
        return {row.step: (row.status, row.attempts) for row in rows}

    async def apple_outcomes(self, member_id: uuid.UUID) -> list[str]:
        """What the audit log says about the Apple revocation (plan, OPEN-11)."""
        rows = await self.session.execute(
            select(AuditEntry.payload["after"]["outcome"].astext)
            .where(AuditEntry.action == "apple_revocation", AuditEntry.target_id == member_id)
            .order_by(AuditEntry.id)
        )
        return list(rows.scalars())

    async def count(self, table: str) -> int:
        return await self.session.scalar(text(f"SELECT count(*) FROM {table}")) or 0  # noqa: S608 -- fixed names (CS-011)

    async def notify(self, kind: str, **event: Any) -> httpx.Response:
        payload = apple_notification(kind, self.clock.now(), **event)
        return await self.api.call("POST", "/auth/apple/notifications", body={"payload": payload})


@pytest.fixture
def world(api: Api, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> World:
    # Tokens are issued and checked by this clock too, so a test can wait for weeks.
    class Now(datetime):
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> Self:
            return cls.fromtimestamp(api.clock.now().timestamp(), tz)

    # PyJWT recognizes dates by their class.
    api.clock.current = Now.fromtimestamp(api.clock.current.timestamp(), UTC)
    monkeypatch.setattr("jwt.api_jwt.datetime", Now)
    monkeypatch.setattr("tests.helpers.providers.datetime", Now)
    return World(api, tmp_path / "ledger")


# --- request ----------------------------------------------------------------------------


async def test_delete_account_from_the_request_to_the_purge(world: World) -> None:
    session, member_id = await world.approved_with_apple()
    assert await world.api.gate(session["access_token"]) == (200, None)
    requested_at = world.clock.now()
    await world.delete(session)

    # At once: the gate is closed and no session is left.
    assert await world.api.gate(session["access_token"]) == (403, "member-not-approved")
    assert await world.api.live_tokens() == 0
    me = await world.me(session)
    assert me["status"] == "deletion_requested"
    assert me["purge_due_at"].startswith((requested_at + 30 * DAY).date().isoformat())
    messages = list(await world.session.scalars(text("SELECT message FROM pgmq.q_jobs")))
    # The first is the comparison with reported purged members, from the first sign-in.
    assert [m["type"] for m in messages] == ["CheckReturningMember", "ContinueDeletion"]
    message = messages[1]

    # The worker handles the job.
    job = ContinueDeletion.model_validate(message["data"])
    await world.tasks().continue_deletion(world.session, job)
    assert await world.steps(member_id) == {
        SESSIONS_STEP: (StepStatus.DONE, 1),
        "recorder": (StepStatus.DONE, 1),
        APPLE_STEP: (StepStatus.DONE, 1),
    }
    assert world.holder.calls == [("cancel", member_id)]
    assert world.api.providers.count(APPLE_REVOKE_URL) == 1
    identity = await world.session.scalar(select(Identity))
    assert identity is not None
    assert identity.apple_refresh_token_enc is None
    # Delivered twice: nothing runs again.
    await world.tasks().continue_deletion(world.session, job)
    assert len(world.holder.calls) == world.api.providers.count(APPLE_REVOKE_URL) == 1

    world.clock.advance(30 * DAY - timedelta(seconds=1))
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(member_id)).status is DELETION_REQUESTED

    world.clock.advance(timedelta(seconds=1))
    await world.tasks().purge_due_accounts(world.session)
    member = await world.member(member_id)
    assert (member.status, member.purged_at) == (MemberStatus.PURGED, world.clock.now())
    assert (member.name, member.phone, member.birth_date, member.email) == (None,) * 4
    assert member.sso_subject_hashes is None
    for table in ("identities", "consents", "refresh_tokens"):
        assert await world.count(table) == 0, table
    assert world.holder.calls[-1] == ("purge", member_id)
    assert await world.ledger.entries() == [PurgeEntry(member_id, world.clock.now())]
    # Again: nothing left to do.
    await world.tasks().purge_due_accounts(world.session)
    assert len(await world.ledger.entries()) == 1
    # A token that would still be valid is worthless, and the same person can start over.
    claims = AccessClaims(member_id, uuid.uuid7())
    token = world.api.app.state.auth.access_tokens.issue(claims, world.clock.now())
    session["access_token"] = token
    response = await world.api.call("GET", "/me", session["access_token"])
    assert problem(response) == (401, "not-authenticated")
    assert (await world.api.member(await world.api.apple_sign_in())).id != member_id


async def test_repeating_the_request_changes_nothing(world: World) -> None:
    session, member_id = await world.approved_with_apple()
    await world.delete(session)
    due = (await world.member(member_id)).purge_due_at
    world.clock.advance(timedelta(minutes=5))
    await world.delete(session)
    assert (await world.member(member_id)).purge_due_at == due
    jobs = await world.session.scalar(
        text("SELECT count(*) FROM pgmq.q_jobs WHERE message->>'type' = 'ContinueDeletion'")
    )
    assert jobs == 1


async def test_only_the_caller_is_deleted(world: World) -> None:
    """The account comes from the token: ids in the request are ignored."""
    victim, victim_id = await world.approved_with_apple()
    attacker = await world.api.onboarded(sub="attacker")
    response = await world.api.client.request(
        "DELETE",
        f"/api/v1/me?id={victim_id}&member_id={victim_id}",
        headers={"Authorization": f"Bearer {attacker['access_token']}"},
        json={"id": str(victim_id), "member_id": str(victim_id)},
    )
    assert response.status_code == NO_CONTENT
    assert (await world.me(attacker))["status"] == "deletion_requested"
    assert (await world.me(victim))["status"] == "approved"
    world.clock.advance(31 * DAY)
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(victim_id)).status is MemberStatus.APPROVED
    assert {what for what in world.holder.calls if what[1] == victim_id} == set()


async def test_every_status_can_delete_and_none_needs_onboarding(world: World) -> None:
    unonboarded = await world.api.sign_in(sub="new")
    await world.delete(unonboarded)
    response = await world.api.call(
        "POST", "/auth/onboarding", unonboarded["access_token"], ONBOARDING
    )
    assert problem(response) == (409, "deletion-requested")
    for status in (MemberStatus.REJECTED, MemberStatus.SUSPENDED):
        session = await world.api.onboarded(sub=status)
        member = await world.api.member(session)
        member.status = status
        member.rejected_at = world.clock.now() if status is MemberStatus.REJECTED else None
        if status is MemberStatus.SUSPENDED:
            member.suspension_reason = SuspensionReason.COORDINATOR
        await world.session.commit()
        await world.delete(session)
        assert (await world.me(session))["status"] == "deletion_requested"


async def test_own_account_routes_need_a_token(world: World) -> None:
    for method, path in (
        ("DELETE", "/me"),
        ("PATCH", "/me"),
        ("POST", "/me/restore"),
        ("GET", "/me/export"),
    ):
        response = await world.api.call(method, path, None, {})
        assert problem(response) == (401, "not-authenticated"), path


@pytest.mark.parametrize("status", ["pending", "approved"])
async def test_every_own_account_mutation_is_limited_per_member(world: World, status: str) -> None:
    session = await (world.api.approved() if status == "approved" else world.api.onboarded())
    member = await world.api.member(session)
    limiter = world.api.app.state.auth.limits.mutation
    for _ in range(MEMBER_MUTATION_LIMIT):
        limiter.check(str(member.id))
    paths = world.api.app.openapi()["paths"]
    mutations = [
        (method.upper(), path.removeprefix("/api/v1").replace("{kind}", "terms"))
        for path, methods in paths.items()
        if path == "/api/v1/me" or path.startswith("/api/v1/me/")
        for method in methods
        if method != "get"
    ]
    assert len(mutations) >= 5
    if status == "pending":  # Only for approved members, so the gate answers first.
        mutations.remove(("PUT", "/me/location"))
        mutations.remove(("POST", "/me/inbox/read"))
    for method, path in mutations:
        response = await world.api.call(method, path, session["access_token"], {})
        assert problem(response) == (429, "rate-limited"), (method, path)
    assert (await world.me(session))["status"] == status


# --- restore ----------------------------------------------------------------------------


async def test_restore_after_signing_in_again(world: World) -> None:
    session, member_id = await world.approved_with_apple()
    await world.delete(session)
    await world.tasks().run_due_steps(world.session)
    world.clock.advance(29 * DAY)

    again = await world.api.apple_sign_in()
    # The new Apple authorization is revoked too, but only after some time to restore.
    await world.tasks().run_due_steps(world.session)
    assert world.api.providers.count(APPLE_REVOKE_URL) == 1
    response = await world.api.call("POST", "/me/restore", again["access_token"])
    assert response.status_code == 200
    assert (response.json()["status"], response.json()["purge_due_at"]) == ("approved", None)
    assert await world.api.gate(again["access_token"]) == (200, None)
    assert (await world.api.renew(again["refresh_token"])).status_code == 200

    world.clock.advance(5 * DAY)
    await world.tasks().run_due_steps(world.session)
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(member_id)).status is MemberStatus.APPROVED
    assert world.api.providers.count(APPLE_REVOKE_URL) == 1
    assert await world.ledger.entries() == []

    again = await world.api.apple_sign_in()
    response = await world.api.call("POST", "/me/restore", again["access_token"])
    assert problem(response) == (409, "deletion-not-requested")


@pytest.mark.parametrize("reason", list(SuspensionReason))
async def test_a_suspended_member_deletes_and_restores_the_suspension(
    world: World, reason: SuspensionReason
) -> None:
    """The deletion is no way around a suspension (CS-021)."""
    session, member_id = await world.approved_with_apple()
    if reason is SuspensionReason.COORDINATOR:
        coordinator = make_member(world.clock.now(), role=Role.COORDINATOR)
        world.session.add(coordinator)
        await world.session.commit()
        await world.api.service.suspend(member_id, by=coordinator.id)
    else:
        path = "/me/consents/church_membership"
        response = await world.api.call("DELETE", path, session["access_token"])
        assert response.status_code == NO_CONTENT
    session = await world.api.apple_sign_in()
    assert (await world.me(session))["status"] == "suspended"
    await world.delete(session)
    await world.tasks().run_due_steps(world.session)

    again = await world.api.apple_sign_in()
    assert (await world.me(again))["status"] == "deletion_requested"
    response = await world.api.call("POST", "/me/restore", again["access_token"])
    assert response.status_code == 200
    restored = response.json()
    assert (restored["status"], restored["suspension_reason"]) == ("suspended", reason)
    assert (await world.member(member_id)).status is MemberStatus.SUSPENDED
    assert await world.api.gate(again["access_token"]) == (403, "member-not-approved")


async def test_a_sign_in_during_the_deletion_is_revoked_unless_restored(world: World) -> None:
    session, member_id = await world.approved_with_apple()
    await world.delete(session)
    await world.tasks().run_due_steps(world.session)
    again = await world.api.apple_sign_in()
    # No long session during a deletion.
    assert problem(await world.api.renew(again["refresh_token"])) == (401, "invalid-refresh-token")
    world.clock.advance(timedelta(hours=1))
    await world.tasks().run_due_steps(world.session)
    assert world.api.providers.count(APPLE_REVOKE_URL) == 2
    assert (await world.steps(member_id))[APPLE_STEP] == (StepStatus.DONE, 1)


async def test_no_restore_after_30_days(world: World) -> None:
    session, _ = await world.approved_with_apple()
    await world.delete(session)
    world.clock.advance(30 * DAY)
    again = await world.api.apple_sign_in()
    response = await world.api.call("POST", "/me/restore", again["access_token"])
    assert problem(response) == (409, "restore-window-closed")


async def test_restoring_while_a_step_runs_rolls_the_step_back(world: World) -> None:
    session, member_id = await world.approved_with_apple()
    await world.delete(session)

    async def cancel(db: AsyncSession, _member: uuid.UUID) -> None:
        # Stands in for the member's request in the middle of the work.
        await db.execute(text("DELETE FROM deletion_steps"))
        await db.commit()
        await db.execute(text("UPDATE users SET name = 'changed by the step'"))

    hook = PersonalData("recorder", world.holder.data.export, world.holder.data.purge, cancel)
    world.holders = (hook,)
    await world.tasks().run_due_steps(world.session)
    assert (await world.member(member_id)).name == ONBOARDING["name"]
    assert await world.steps(member_id) == {}


# --- steps ------------------------------------------------------------------------------


async def test_apple_outage_backs_off_dead_letters_and_does_not_stop_the_purge(
    world: World, caplog: pytest.LogCaptureFixture
) -> None:
    session, member_id = await world.approved_with_apple()
    await world.delete(session)
    world.api.providers.revoke_status = 503
    started, tries = world.clock.now(), []
    # Every 5 minutes for 3 days, as the worker would do every minute.
    for _ in range(3 * 24 * 12):
        before = world.api.providers.count(APPLE_REVOKE_URL)
        await world.tasks().run_due_steps(world.session)
        if world.api.providers.count(APPLE_REVOKE_URL) > before:
            tries.append(world.clock.now() - started)
        world.clock.advance(timedelta(minutes=5))
    assert len(tries) == 8
    assert tries[-1] == timedelta(hours=48)
    steps = await world.steps(member_id)
    assert steps[APPLE_STEP] == (StepStatus.FAILED, 8)
    assert steps["recorder"] == (StepStatus.DONE, 1), "a failing step does not hold the others"

    row = (await world.session.execute(text("SELECT message, headers FROM pgmq.q_jobs_dlq"))).one()
    assert row.message["data"]["member_id"] == str(member_id)
    assert row.headers["handler"] == APPLE_STEP
    assert row.headers["last_error"] == "app.core.identity.AppleRevokeError"
    # One error record, which is one Sentry event.
    errors = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert [r.getMessage() for r in errors] == ["deletion step gave up"]

    # A coordinator replays the dead letter: a fresh set of tries.
    world.api.providers.revoke_status = 200
    job = ContinueDeletion.model_validate(row.message["data"])
    await world.tasks().continue_deletion(world.session, job)
    assert (await world.steps(member_id))[APPLE_STEP] == (StepStatus.DONE, 1)
    assert await world.apple_outcomes(member_id) == ["failed", "revoked"]


async def test_the_purge_runs_whatever_the_steps_did(world: World) -> None:
    session, member_id = await world.approved_with_apple()
    await world.delete(session)
    world.api.providers.outage = unreachable
    world.holder.failing = {"cancel"}
    world.clock.advance(30 * DAY)
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(member_id)).status is MemberStatus.PURGED
    assert await world.steps(member_id) == {
        SESSIONS_STEP: (StepStatus.DONE, 1),
        "recorder": (StepStatus.FAILED, 1),
        APPLE_STEP: (StepStatus.FAILED, 1),
    }
    assert await world.apple_outcomes(member_id) == ["failed"]
    # The outcome is recorded without the exception's message.
    recorded = await world.session.scalar(
        text("SELECT string_agg(last_error, ' ') FROM deletion_steps")
    )
    assert recorded == "app.core.identity.AppleRevokeError builtins.RuntimeError"
    # Replaying a dead letter of a purged account does nothing.
    await world.tasks().continue_deletion(world.session, ContinueDeletion(member_id=member_id))
    assert (await world.steps(member_id))[APPLE_STEP] == (StepStatus.FAILED, 1)


async def test_steps_without_apple_credentials(world: World) -> None:
    session, member_id = await world.approved_with_apple()
    google = await world.api.onboarded(sub="google-only")
    await world.delete(session)
    await world.delete(google)
    tasks = DeletionTasks(world.holders, None, world.ledger, PEPPER, world.clock)
    await tasks.run_due_steps(world.session)
    # A stored token stays an open problem; with no token there is nothing to revoke.
    assert (await world.steps(member_id))[APPLE_STEP] == (StepStatus.PENDING, 1)
    google_id = (await world.api.member(google)).id
    assert (await world.steps(google_id))[APPLE_STEP] == (StepStatus.DONE, 1)
    assert await world.apple_outcomes(member_id) == []
    assert await world.apple_outcomes(google_id) == ["not_needed"]


async def test_a_sign_in_while_apple_is_called_is_revoked_too(world: World) -> None:
    """The running try must not close the step that the sign-in reopened."""
    session, member_id = await world.approved_with_apple()
    await world.delete(session)
    real, signed_in = world.api.app.state.auth.apple, False

    class Slow:
        async def revoke(self, token: str) -> None:
            nonlocal signed_in
            if not signed_in:
                signed_in = True
                await world.api.apple_sign_in()
            await real.revoke(token)

    tasks = DeletionTasks(world.holders, cast("Any", Slow()), world.ledger, PEPPER, world.clock)
    await tasks.run_due_steps(world.session)
    assert (await world.steps(member_id))[APPLE_STEP] == (StepStatus.PENDING, 0)
    world.clock.advance(timedelta(hours=1))
    await tasks.run_due_steps(world.session)
    assert (await world.steps(member_id))[APPLE_STEP] == (StepStatus.DONE, 1)
    assert world.api.providers.count(APPLE_REVOKE_URL) == 2
    identity = await world.session.scalar(select(Identity))
    assert identity is not None
    assert identity.apple_refresh_token_enc is None


async def test_a_step_that_hangs_or_is_killed_ends_too(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    session, member_id = await world.approved_with_apple()
    await world.delete(session)

    async def hang(_db: AsyncSession, _member: uuid.UUID) -> None:
        await asyncio.sleep(60)

    # Long enough for the Apple step, which runs too.
    monkeypatch.setattr("app.modules.membership.service.STEP_TIMEOUT_SECONDS", 0.5)
    world.holders = (
        PersonalData("recorder", world.holder.data.export, world.holder.data.purge, hang),
    )
    await world.tasks().run_due_steps(world.session)
    assert (await world.steps(member_id))["recorder"] == (StepStatus.PENDING, 1)

    # The process died during the last try.
    await world.session.execute(
        text("UPDATE deletion_steps SET attempts = 8 WHERE step = 'recorder'")
    )
    await world.session.commit()
    world.clock.advance(DAY)
    await world.tasks().run_due_steps(world.session)
    assert (await world.steps(member_id))["recorder"] == (StepStatus.FAILED, 8)
    assert await world.count("pgmq.q_jobs_dlq") == 1


# --- purge ------------------------------------------------------------------------------


@pytest.mark.parametrize("broken", ["ledger", "holder"])
async def test_a_failed_purge_changes_nothing_and_does_not_stop_the_others(
    world: World, broken: str
) -> None:
    session, member_id = await world.approved_with_apple()
    await world.delete(session)
    world.clock.advance(30 * DAY)
    if broken == "holder":
        world.holder.failing = {"purge"}
    tasks = world.tasks(BrokenLedger(Path("unused")) if broken == "ledger" else None)
    with pytest.raises(PurgeFailedError):
        await tasks.purge_due_accounts(world.session)
    member = await world.member(member_id)
    assert (member.status, member.name) == (DELETION_REQUESTED, ONBOARDING["name"])
    assert await world.count("identities") == 1
    assert await world.ledger.entries() == []

    world.holder.failing = set()
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(member_id)).status is MemberStatus.PURGED


async def test_pending_accounts_are_purged_after_30_days(world: World) -> None:
    waiting = await world.api.onboarded(sub="waiting")
    waiting_id = (await world.api.member(waiting)).id
    _, approved_id = await world.approved_with_apple()
    world.clock.advance(30 * DAY - timedelta(seconds=1))
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(waiting_id)).status is MemberStatus.PENDING

    world.clock.advance(timedelta(seconds=1))
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(waiting_id)).status is MemberStatus.PURGED
    assert (await world.member(approved_id)).status is MemberStatus.APPROVED
    assert [entry.user_id for entry in await world.ledger.entries()] == [waiting_id]


async def reject(world: World, member_id: uuid.UUID) -> None:
    member = await world.member(member_id)
    member.status, member.rejected_at = MemberStatus.REJECTED, world.clock.now()
    await world.session.commit()


async def test_rejected_accounts_are_purged_after_a_year(world: World) -> None:
    session = await world.api.apple_sign_in()
    member_id = (await world.api.member(session)).id
    world.clock.advance(20 * DAY)
    await reject(world, member_id)
    world.clock.advance(365 * DAY - timedelta(seconds=1))
    # The same sign-in is still the rejected account.
    again = await world.api.apple_sign_in()
    assert (await world.api.member(again)).id == member_id
    exported = await world.api.call("GET", "/me/export", again["access_token"])
    assert exported.json()["rejected_at"] is not None
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(member_id)).status is MemberStatus.REJECTED

    world.clock.advance(timedelta(seconds=1))
    await world.tasks().purge_due_accounts(world.session)
    purged = await world.member(member_id)
    assert (purged.status, purged.rejected_at, purged.email) == (MemberStatus.PURGED, None, None)
    assert [entry.user_id for entry in await world.ledger.entries()] == [member_id]
    assert (await world.steps(member_id))[APPLE_STEP] == (StepStatus.DONE, 1)
    assert world.api.providers.count(APPLE_REVOKE_URL) == 1
    # Now the person may register again, as anybody else.
    new = await world.api.member(await world.api.apple_sign_in())
    assert (new.id != member_id, new.status) == (True, MemberStatus.PENDING)


async def test_an_expired_rejection_cannot_be_restored(world: World) -> None:
    session = await world.api.apple_sign_in()
    member_id = (await world.api.member(session)).id
    await reject(world, member_id)
    world.api.providers.revoke_status = 503  # So that the purge waits, for 48 hours at most.
    world.clock.advance(365 * DAY)
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(member_id)).status is DELETION_REQUESTED
    again = await world.api.apple_sign_in()
    response = await world.api.call("POST", "/me/restore", again["access_token"])
    assert problem(response) == (409, "restore-window-closed")


async def test_a_rejected_member_who_asks_for_deletion_waits_30_days(world: World) -> None:
    session = await world.api.apple_sign_in()
    member_id = (await world.api.member(session)).id
    await reject(world, member_id)
    world.clock.advance(350 * DAY)
    again = await world.api.apple_sign_in()
    await world.delete(again)
    world.clock.advance(20 * DAY)  # The year is over, but the request has its own date.
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(member_id)).status is DELETION_REQUESTED
    world.clock.advance(10 * DAY)
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(member_id)).status is MemberStatus.PURGED


async def test_an_expired_account_waits_for_apple_but_only_48_hours(
    world: World, caplog: pytest.LogCaptureFixture
) -> None:
    session = await world.api.apple_sign_in()
    member_id = (await world.api.member(session)).id
    world.api.providers.revoke_status = 503
    world.clock.advance(30 * DAY)
    for _ in range(48):
        await world.tasks().purge_due_accounts(world.session)
        await world.tasks().run_due_steps(world.session)
        assert (await world.member(member_id)).status is DELETION_REQUESTED
        world.clock.advance(timedelta(hours=1))
    assert world.api.providers.count(APPLE_REVOKE_URL) == 7, "on the schedule, not every hour"
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(member_id)).status is MemberStatus.PURGED
    assert (await world.steps(member_id))[APPLE_STEP] == (StepStatus.FAILED, 8)
    assert [r.getMessage() for r in caplog.records if r.levelno == logging.ERROR] == [
        "deletion step gave up"
    ]


async def test_an_expired_account_cannot_come_back_when_its_purge_fails(world: World) -> None:
    """Else the ledger could name an account that a coordinator approved afterwards."""
    session = await world.api.onboarded(sub="waiting")
    member_id = (await world.api.member(session)).id
    world.clock.advance(30 * DAY)
    with pytest.raises(PurgeFailedError):
        await world.tasks(BrokenLedger(Path("unused"))).purge_due_accounts(world.session)
    member = await world.member(member_id)
    assert member.status is DELETION_REQUESTED
    again = await world.api.sign_in(sub="waiting")
    response = await world.api.call("POST", "/me/restore", again["access_token"])
    assert problem(response) == (409, "restore-window-closed")


async def test_replay_purges_accounts_that_a_backup_brought_back(world: World) -> None:
    _, member_id = await world.approved_with_apple()
    other = await world.api.onboarded(sub="other")
    other_id = (await world.api.member(other)).id
    due = await world.api.onboarded(sub="due")
    due_id = (await world.api.member(due)).id
    await world.delete(due)
    purged_at = world.clock.now() - DAY
    await world.ledger.append(PurgeEntry(member_id, purged_at))
    await world.ledger.append(PurgeEntry(uuid.uuid7(), purged_at))  # Newer than the backup.
    world.clock.advance(30 * DAY)

    assert await world.tasks().replay_purges(world.session) == 1
    member = await world.member(member_id)
    assert (member.status, member.name, member.purged_at) == (
        MemberStatus.PURGED,
        None,
        purged_at,
    )
    assert (await world.member(due_id)).status is MemberStatus.PURGED
    assert (await world.member(other_id)).status is MemberStatus.PENDING
    assert len(await world.ledger.entries()) == 3, "only the due purge is a new entry"
    assert await world.tasks().replay_purges(world.session) == 0


async def test_replay_has_no_deadline(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    """The hourly task continues in its next run. The command must not leave accounts behind."""
    session, member_id = await world.approved_with_apple()
    await world.delete(session)
    world.clock.advance(30 * DAY)
    monkeypatch.setattr("app.modules.membership.service.TASK_BUDGET_SECONDS", 0)
    await world.tasks().purge_due_accounts(world.session)
    assert (await world.member(member_id)).status is DELETION_REQUESTED
    await world.tasks().replay_purges(world.session)
    assert (await world.member(member_id)).status is MemberStatus.PURGED


async def test_subject_hashes_stay_only_while_a_report_needs_them(world: World) -> None:
    session, member_id = await world.approved_with_apple()
    await world.delete(session)
    world.holder.has_report = True
    world.clock.advance(30 * DAY)
    await world.tasks().purge_due_accounts(world.session)
    expected = [hash_subject(PEPPER, Provider.APPLE, "subject-1")]
    assert (await world.member(member_id)).sso_subject_hashes == expected
    assert "subject-1" not in expected[0]

    world.clock.advance(364 * DAY)
    await world.tasks().forget_subject_hashes(world.session)
    assert (await world.member(member_id)).sso_subject_hashes == expected
    world.clock.advance(DAY)
    await world.tasks().forget_subject_hashes(world.session)
    assert (await world.member(member_id)).sso_subject_hashes is None


async def test_subject_hashes_go_with_the_last_report(world: World) -> None:
    session, member_id = await world.approved_with_apple()
    await world.delete(session)
    world.holder.has_report = True
    world.clock.advance(30 * DAY)
    without_pepper = DeletionTasks(world.holders, None, world.ledger, None, world.clock)
    with pytest.raises(PurgeFailedError):
        await without_pepper.purge_due_accounts(world.session)
    await world.tasks().purge_due_accounts(world.session)
    world.holder.has_report = False
    await world.tasks().forget_subject_hashes(world.session)
    assert (await world.member(member_id)).sso_subject_hashes is None


async def test_expired_refresh_tokens_are_deleted(world: World) -> None:
    await world.api.sign_in()
    world.clock.advance(timedelta(days=1))
    live = await world.api.sign_in()
    world.clock.advance(timedelta(days=29))
    await world.tasks().delete_expired_sessions(world.session)
    await world.session.commit()
    assert await world.count("refresh_tokens") == 1
    assert (await world.api.renew(live["refresh_token"])).status_code == 200


# --- database rules ---------------------------------------------------------------------


@pytest.mark.parametrize(
    "change",
    [
        "status = 'purged', purged_at = now()",
        "status = 'deletion_requested'",
        "status = 'purged', name = NULL, phone = NULL, birth_date = NULL, email = NULL",
        "sso_subject_hashes = '{x}'",
    ],
)
async def test_the_database_refuses_half_deleted_members(world: World, change: str) -> None:
    await world.api.onboarded()
    with pytest.raises(IntegrityError):
        await world.session.execute(text(f"UPDATE users SET {change}"))  # noqa: S608 -- fixed statements (CS-011)


# --- profile and export -----------------------------------------------------------------


async def test_patch_me_changes_name_and_phone_only(world: World) -> None:
    session = await world.api.onboarded()
    token = session["access_token"]
    body = {
        "name": "  Ana Souza ",
        "role": "admin",
        "status": "approved",
        "birth_date": "2000-01-01",
    }
    response = await world.api.call("PATCH", "/me", token, body)
    assert response.status_code == 200
    me = await world.me(session)
    assert response.json() == me
    assert (me["name"], me["phone"]) == ("Ana Souza", ONBOARDING["phone"])
    assert (me["role"], me["status"], me["birth_date"]) == ("member", "pending", "1990-05-20")

    response = await world.api.call("PATCH", "/me", token, {"phone": "+5521987654321"})
    assert (response.json()["name"], response.json()["phone"]) == ("Ana Souza", "+5521987654321")
    for invalid in ({"phone": "123"}, {"name": "x"}, {"name": "a\nb"}):
        response = await world.api.call("PATCH", "/me", token, invalid)
        assert problem(response) == (422, "validation-error")


async def test_patch_me_needs_a_finished_registration(world: World) -> None:
    session = await world.api.sign_in()
    response = await world.api.call("PATCH", "/me", session["access_token"], {"name": "Ana Souza"})
    assert problem(response) == (409, "not-onboarded")


async def test_export_has_everything_about_the_caller_and_no_credentials(world: World) -> None:
    await world.api.onboarded(sub="someone-else", email="else@example.com")
    session, member_id = await world.approved_with_apple()
    response = await world.api.call("GET", "/me/export", session["access_token"])
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    export = response.json()
    assert export["profile"]["id"] == str(member_id)
    assert export["profile"]["phone"] == ONBOARDING["phone"]
    assert [i["subject"] for i in export["identities"]] == ["subject-1"]
    assert {c["kind"] for c in export["consents"]} == {c["kind"] for c in ONBOARDING["consents"]}
    assert len(export["sessions"]) == 1
    assert export["other"] == {"recorder": {"kept": 1}}
    assert "else@example.com" not in response.text
    assert "token" not in json.dumps(export)

    await world.delete(session)
    response = await world.api.call("GET", "/me/export", session["access_token"])
    assert response.status_code == 200, "also during the deletion"


# --- Apple notifications ----------------------------------------------------------------


async def test_apple_account_deleted_starts_the_deletion(world: World) -> None:
    _, member_id = await world.approved_with_apple()
    bystander = (await world.api.member(await world.api.onboarded(sub="google-user"))).id
    world.clock.advance(DAY)
    assert (await world.notify("account-deleted")).status_code == NO_CONTENT
    member = await world.member(member_id)
    assert (member.status, member.purge_due_at) == (
        DELETION_REQUESTED,
        world.clock.now() + 30 * DAY,
    )
    # Delivered again later: the date stays.
    world.clock.advance(DAY)
    assert (await world.notify("account-deleted")).status_code == NO_CONTENT
    assert (await world.member(member_id)).purge_due_at == world.clock.now() + 29 * DAY
    assert (await world.member(bystander)).status is MemberStatus.PENDING


async def test_apple_notifications_reach_only_apple_identities(world: World) -> None:
    """A Google account with the same subject is someone else."""
    google = await world.api.onboarded(sub="subject-1")
    assert (await world.notify("account-deleted")).status_code == NO_CONTENT
    assert (await world.notify("account-deleted", sub="unknown")).status_code == NO_CONTENT
    assert (await world.api.member(google)).status is MemberStatus.PENDING


async def test_apple_consent_revoked_ends_the_sessions(world: World) -> None:
    session, member_id = await world.approved_with_apple()
    world.clock.advance(timedelta(minutes=1))
    assert (await world.notify("consent-revoked")).status_code == NO_CONTENT
    assert problem(await world.api.renew(session["refresh_token"]))[0] == 401
    assert (await world.member(member_id)).status is MemberStatus.APPROVED
    identity = await world.session.scalar(select(Identity))
    assert identity is not None
    assert identity.apple_refresh_token_enc is None


async def test_an_old_apple_notification_is_ignored(world: World) -> None:
    """Replaying what Apple once signed must not delete or sign out the account."""
    _, member_id = await world.approved_with_apple()
    world.clock.advance(timedelta(minutes=1))
    payload = apple_notification("account-deleted", world.clock.now())
    world.clock.advance(timedelta(minutes=1))
    session = await world.api.apple_sign_in()
    body = {"payload": payload}
    response = await world.api.call("POST", "/auth/apple/notifications", body=body)
    assert response.status_code == NO_CONTENT
    assert (await world.member(member_id)).status is MemberStatus.APPROVED
    assert (await world.api.renew(session["refresh_token"])).status_code == 200


async def test_apple_email_changes(world: World) -> None:
    _, member_id = await world.approved_with_apple()
    for kind, stored in (("email-disabled", None), ("email-enabled", "relay@example.com")):
        assert (await world.notify(kind, email="relay@example.com")).status_code == NO_CONTENT
        assert (await world.member(member_id)).email == stored
        identity = await world.session.scalar(select(Identity))
        assert identity is not None
        assert identity.email_at_provider == stored


async def test_apple_notifications_must_be_signed_by_apple(world: World) -> None:
    _, member_id = await world.approved_with_apple()
    path = "/auth/apple/notifications"
    response = await world.api.call("POST", path, body={"payload": "forged"})
    assert problem(response) == (401, "invalid-apple-notification")
    assert (await world.notify("something-new")).status_code == NO_CONTENT
    world.api.reset_limits()  # New components, so Apple's keys are not cached.
    world.api.providers.outage = unreachable
    assert problem(await world.notify("account-deleted")) == (503, "provider-unavailable")
    assert (await world.member(member_id)).status is MemberStatus.APPROVED


async def test_the_retry_schedule_survives_a_worker_restart(world: World) -> None:
    """The schedule is in the table: a new worker continues with the count it finds."""
    session, member_id = await world.approved_with_apple()
    await world.delete(session)
    world.api.providers.revoke_status = 500
    await world.tasks().run_due_steps(world.session)
    world.session.expunge_all()
    world.clock.advance(timedelta(minutes=5))
    await world.tasks().run_due_steps(world.session)
    assert (await world.steps(member_id))[APPLE_STEP] == (StepStatus.PENDING, 2)


async def test_consents_can_be_changed_during_the_deletion(world: World) -> None:
    """Withdrawing the church-membership consent still counts after a restore."""
    session, _ = await world.approved_with_apple()
    await world.delete(session)
    path, token = "/me/consents/church_membership", session["access_token"]
    granted = await world.api.call("PUT", "/me/consents/analytics", token, {"version": "1"})
    assert granted.status_code == 200
    assert (await world.api.call("DELETE", path, token)).status_code == NO_CONTENT
    restored = (await world.api.call("POST", "/me/restore", token)).json()
    assert (restored["status"], restored["suspension_reason"]) == ("suspended", "consent_withdrawn")


# --- blocks and reports (CS-010) --------------------------------------------------------


async def report(
    world: World, reported_id: uuid.UUID, status: ReportStatus = ReportStatus.OPEN, **values: Any
) -> MemberReport:
    reporter = values.pop("reporter", None) or make_member(world.clock.now())
    reported = await world.member(reported_id)
    world.session.add(reporter)
    await world.session.flush()
    filed = MemberReport.file(
        reporter,
        reported,
        booking_id=None,
        reason=ReportReason.SAFETY,
        details="Relato mantido",
        filed_today=0,
        now=world.clock.now(),
    )
    filed.status = status
    if status is not ReportStatus.OPEN:
        coordinator = make_member(world.clock.now(), role=Role.COORDINATOR)
        world.session.add(coordinator)
        await world.session.flush()
        filed.reviewed_by, filed.reviewed_at = coordinator.id, world.clock.now()
    world.session.add(filed)
    await world.session.commit()
    await world.session.refresh(filed)
    return filed


def with_safety(world: World) -> None:
    world.holders = (world.holder.data, SAFETY_DATA)
    world.api.app.state.personal_data = world.holders


async def purged(world: World, session: dict[str, Any]) -> None:
    await world.delete(session)
    world.clock.advance(30 * DAY)
    await world.tasks().purge_due_accounts(world.session)


async def recognize(world: World) -> Member:
    """A new sign-in with the same Apple account, and the worker's check of it."""
    again = await world.api.apple_sign_in()
    newcomer = await world.api.member(again)
    jobs = await world.session.scalars(
        text("SELECT message FROM pgmq.q_jobs WHERE message->>'type' = 'CheckReturningMember'")
    )
    (job,) = [j for j in jobs if j["data"]["member_id"] == str(newcomer.id)]
    for _ in range(2):  # Delivered twice.
        await world.tasks().check_returning_member(
            world.session, CheckReturningMember.model_validate(job["data"])
        )
        await world.session.commit()
    return await world.member(newcomer.id)


async def recognitions(world: World) -> list[dict[str, str]]:
    rows = await world.session.scalars(
        text(
            "SELECT message->'data' FROM pgmq.q_domain_events"
            " WHERE message->>'type' = 'ReturningMemberRecognized'"
        )
    )
    return list(rows)


@pytest.mark.parametrize("status", [ReportStatus.OPEN, ReportStatus.ACTIONED])
async def test_a_reported_member_who_comes_back_is_flagged(
    world: World, status: ReportStatus
) -> None:
    with_safety(world)
    session, member_id = await world.approved_with_apple()
    filed = await report(world, member_id, status)
    await purged(world, session)
    tombstone = await world.member(member_id)
    assert tombstone.status is MemberStatus.PURGED
    assert tombstone.sso_subject_hashes == [hash_subject(PEPPER, Provider.APPLE, "subject-1")]

    newcomer = await recognize(world)
    assert newcomer.id != member_id
    assert newcomer.recognized_as == member_id
    ((seen),) = await recognitions(world)
    assert (seen["member_id"], seen["tombstone_id"]) == (str(newcomer.id), str(member_id))
    # The report stays with the tombstone, details and all (ADR 0009).
    kept = await world.session.get(MemberReport, filed.id, populate_existing=True)
    assert kept is not None
    assert (kept.reported_id, kept.details) == (member_id, "Relato mantido")


async def test_a_suspended_and_reported_member_who_comes_back_is_flagged(world: World) -> None:
    """Deleting the account from the suspension hides nothing: the new one waits for approval,
    and coordinators are told who it is (CS-021)."""
    with_safety(world)
    session, member_id = await world.approved_with_apple()
    await report(world, member_id, ReportStatus.ACTIONED)
    member = await world.member(member_id)
    member.suspend(SuspensionReason.COORDINATOR)
    await world.session.commit()
    await purged(world, session)

    newcomer = await recognize(world)
    assert newcomer.id != member_id
    assert (newcomer.status, newcomer.recognized_as) == (MemberStatus.PENDING, member_id)
    ((seen),) = await recognitions(world)
    assert (seen["member_id"], seen["tombstone_id"]) == (str(newcomer.id), str(member_id))


async def test_a_reviewed_report_does_not_recognize_anybody(world: World) -> None:
    with_safety(world)
    session, member_id = await world.approved_with_apple()
    await report(world, member_id, ReportStatus.REVIEWED)
    await purged(world, session)
    assert (await world.member(member_id)).sso_subject_hashes is None
    newcomer = await recognize(world)
    assert newcomer.recognized_as is None
    assert await recognitions(world) == []


async def test_without_the_pepper_nobody_is_compared(world: World) -> None:
    session = await world.api.sign_in(sub="subject-new")
    member = await world.api.member(session)
    tasks = DeletionTasks(world.holders, None, world.ledger, None, world.clock)
    await tasks.check_returning_member(world.session, CheckReturningMember(member_id=member.id))
    assert (await world.member(member.id)).recognized_as is None


async def test_blocks_and_reports_in_the_export_and_the_purge(world: World) -> None:
    with_safety(world)
    session, member_id = await world.approved_with_apple()
    other = make_member(world.clock.now())
    world.session.add(other)
    await world.session.flush()
    other_id = other.id
    for blocker, blocked in ((member_id, other_id), (other_id, member_id)):
        world.session.add(
            MemberBlock(blocker_id=blocker, blocked_id=blocked, created_at=world.clock.now())
        )
    await world.session.commit()
    mine = (await report(world, other_id, reporter=await world.member(member_id))).id
    about_me = (await report(world, member_id)).id

    exported = (await world.api.call("GET", "/me/export", session["access_token"])).json()
    safety = exported["other"]["safety"]
    assert [b["member_id"] for b in safety["blocks"]] == [str(other_id)]
    (filed,) = safety["reports"]
    assert (filed["id"], filed["details"]) == (str(mine), "Relato mantido")
    assert "status" not in filed
    assert str(about_me) not in json.dumps(exported), "reports about them stay private"

    await purged(world, session)
    blocks = await world.session.scalar(
        text("SELECT count(*) FROM member_blocks WHERE :id IN (blocker_id, blocked_id)"),
        {"id": member_id},
    )
    assert blocks == 0
    reports = await world.session.scalar(text("SELECT count(*) FROM member_reports"))
    assert reports == 2, "both reports stay, linked to the tombstone"


async def test_reports_are_deleted_after_a_year(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, member_id = await world.approved_with_apple()
    old = await report(world, member_id)
    world.clock.advance(200 * DAY)
    recent = await report(world, member_id)
    monkeypatch.setattr("app.modules.membership.service._CLOCK", world.clock)
    world.clock.advance(166 * DAY)
    await forget_old_reports(world.session)
    await world.session.commit()
    left = await world.session.scalars(text("SELECT id FROM member_reports"))
    assert list(left) == [recent.id]
    assert old.id != recent.id
