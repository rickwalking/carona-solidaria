"""Concurrent requests on separate connections, with real commits."""

import asyncio
import contextlib
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine

from app.core.auth import AuthComponents
from app.core.db import create_sessionmaker
from app.core.errors import AppError
from app.core.identity import Provider, SsoCredentials
from app.core.purge_ledger import DirectoryPurgeLedger
from app.core.settings import ConsentVersions
from app.modules.membership.models import ConsentKind, MemberStatus
from app.modules.membership.repository import MembershipRepository
from app.modules.membership.schemas import SessionRead
from app.modules.membership.service import (
    AccountService,
    DeletionTasks,
    InvalidRefreshTokenError,
    MembershipService,
    PersonalData,
)
from tests.helpers.database import Database
from tests.helpers.providers import FakeProviders, google_claims, make_auth, sign

ROUNDS = 10


class Server:
    """Every call gets its own session, like every request does."""

    def __init__(self, engine: AsyncEngine, auth: AuthComponents) -> None:
        self._sessions, self._auth = create_sessionmaker(engine), auth

    async def run(self, method: str, *args: Any) -> Any:
        async with self._sessions() as session:
            service = MembershipService(
                MembershipRepository(session), self._auth, ConsentVersions()
            )
            return await getattr(service, method)(*args)

    async def account(self, method: str, member_id: uuid.UUID) -> Any:
        async with self._sessions() as session:
            service = AccountService(session, self._auth, ConsentVersions(), ())
            return await getattr(service, method)(member_id)

    async def purge(self, ledger: DirectoryPurgeLedger) -> None:
        async with self._sessions() as session:
            tasks = DeletionTasks((), None, ledger, None, self._auth.clock)
            await tasks.purge_requested(session)

    async def sign_in(self) -> SessionRead:
        credentials = SsoCredentials(sign(google_claims()))
        session = await self.run("sign_in", Provider.GOOGLE, credentials)
        assert isinstance(session, SessionRead)
        return session

    async def refresh(self, token: str) -> SessionRead | None:
        try:
            session = await self.run("refresh", token)
        except InvalidRefreshTokenError:
            return None
        assert isinstance(session, SessionRead)
        return session

    async def execute(self, statement: str) -> None:
        async with self._sessions.begin() as session:
            await session.execute(text(statement))

    async def scalar(self, statement: str) -> Any:
        async with self._sessions() as session:
            return await session.scalar(text(statement))


LIVE = "SELECT count(*) FROM refresh_tokens WHERE revoked_at IS NULL"


@pytest.fixture
async def server(database: Database, app_engine: AsyncEngine) -> AsyncIterator[Server]:
    yield Server(app_engine, make_auth(FakeProviders()))
    owner = create_async_engine(database.url("carona_owner"))
    async with owner.begin() as connection:
        await connection.execute(
            text("TRUNCATE users, identities, consents, refresh_tokens, deletion_steps")
        )
        await connection.execute(text("DELETE FROM pgmq.q_jobs"))
    await owner.dispose()


async def test_concurrent_use_of_one_refresh_token(server: Server) -> None:
    """At most one request wins, and the reuse then revokes what it got."""
    for _ in range(ROUNDS):
        token = (await server.sign_in()).refresh_token
        results = await asyncio.gather(*(server.refresh(token) for _ in range(5)))
        (winner,) = [result for result in results if result]
        assert await server.refresh(winner.refresh_token) is None
        assert await server.scalar(LIVE) == 0


async def test_reuse_racing_the_next_rotation_leaves_no_live_token(server: Server) -> None:
    """The token inserted by the rotation must not escape the revocation."""
    for _ in range(ROUNDS):
        stolen = (await server.sign_in()).refresh_token
        current = await server.refresh(stolen)
        assert current is not None
        await asyncio.gather(server.refresh(stolen), server.refresh(current.refresh_token))
        assert await server.scalar(LIVE) == 0


async def test_logout_racing_a_refresh_leaves_no_live_token(server: Server) -> None:
    for _ in range(ROUNDS):
        session = await server.sign_in()
        current = await server.run("authenticate", session.access_token)
        await asyncio.gather(server.run("sign_out", current), server.refresh(session.refresh_token))
        assert await server.scalar(LIVE) == 0


async def test_withdrawal_racing_a_refresh_leaves_no_live_token(server: Server) -> None:
    for _ in range(ROUNDS):
        session = await server.sign_in()
        current = await server.run("authenticate", session.access_token)
        async with server._sessions() as setup:
            await setup.execute(
                text("UPDATE users SET status = 'approved', suspension_reason = NULL")
            )
            await setup.commit()
        await asyncio.gather(
            server.run("withdraw_consent", current.id, ConsentKind.CHURCH_MEMBERSHIP),
            server.refresh(session.refresh_token),
        )
        assert await server.scalar(LIVE) == 0
        assert await server.scalar("SELECT status FROM users") == MemberStatus.SUSPENDED


async def test_concurrent_first_sign_ins_create_one_member(server: Server) -> None:
    sessions = await asyncio.gather(*(server.sign_in() for _ in range(5)))
    assert len({session.refresh_token for session in sessions}) == 5
    assert await server.scalar("SELECT count(*) FROM users") == 1
    assert await server.scalar("SELECT count(*) FROM identities") == 1


async def test_concurrent_grants_leave_one_active_consent(server: Server) -> None:
    session = await server.sign_in()
    current = await server.run("authenticate", session.access_token)
    await asyncio.gather(
        *(server.run("grant_consent", current.id, ConsentKind.TERMS, "1") for _ in range(5))
    )
    assert await server.scalar("SELECT count(*) FROM consents") == 1


async def test_deletion_racing_a_refresh_leaves_no_live_token(server: Server) -> None:
    for _ in range(ROUNDS):
        session = await server.sign_in()
        current = await server.run("authenticate", session.access_token)
        await asyncio.gather(
            server.account("request_deletion", current.id), server.refresh(session.refresh_token)
        )
        assert await server.scalar(LIVE) == 0
        await server.account("restore", current.id)


async def test_concurrent_requests_start_one_deletion(server: Server) -> None:
    session = await server.sign_in()
    current = await server.run("authenticate", session.access_token)
    await asyncio.gather(*(server.account("request_deletion", current.id) for _ in range(5)))
    assert await server.scalar("SELECT count(*) FROM pgmq.q_jobs") == 1
    assert await server.scalar("SELECT count(*) FROM deletion_steps") == 2


async def test_an_identity_is_read_again_from_the_database(server: Server) -> None:
    """Apple's notifications compare it under the lock with a sign-in that just committed."""
    await server.sign_in()
    async with server._sessions() as session:
        repository = MembershipRepository(session)
        before = await repository.find_identity(Provider.GOOGLE, "subject-1")
        assert before is not None
        first = before.signed_in_at
        await server.execute("UPDATE identities SET signed_in_at = now() + interval '1 day'")
        again = await repository.find_identity(Provider.GOOGLE, "subject-1")
        assert again is not None
        assert again.signed_in_at != first


async def test_a_step_that_hangs_in_a_query_is_cancelled(
    server: Server, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The cancelled connection is lost; the failure is still recorded, on a new one."""

    async def hang(session: AsyncSession, _member: uuid.UUID) -> None:
        await session.execute(text("SELECT pg_sleep(60)"))

    async def export(_session: AsyncSession, _member: uuid.UUID) -> dict[str, object]:
        return {}

    async def purge(_session: AsyncSession, _member: uuid.UUID) -> None: ...

    monkeypatch.setattr("app.modules.membership.service.STEP_TIMEOUT_SECONDS", 0.2)
    holders = (PersonalData("slow", export, purge, hang),)
    session = await server.sign_in()
    current = await server.run("authenticate", session.access_token)
    async with server._sessions() as db:
        account = AccountService(db, server._auth, ConsentVersions(), holders)
        await account.request_deletion(current.id)
        ledger = DirectoryPurgeLedger(tmp_path)
        await DeletionTasks(holders, None, ledger, None, server._auth.clock).run_due_steps(db)
    steps = "SELECT string_agg(concat_ws(' ', step, status, last_error), ', ' ORDER BY step)"
    assert await server.scalar(f"{steps} FROM deletion_steps") == (
        "membership.apple done, membership.sessions done, slow pending builtins.TimeoutError"
    )


async def test_a_purge_racing_a_sign_in_never_revives_the_account(
    server: Server, tmp_path: Path
) -> None:
    """The sign-in either comes first and is erased, or finds no account and starts again."""
    ledger = DirectoryPurgeLedger(tmp_path)
    for purged in range(1, ROUNDS + 1):
        session = await server.sign_in()
        current = await server.run("authenticate", session.access_token)
        await server.account("request_deletion", current.id)
        await server.execute("UPDATE users SET purge_due_at = now() WHERE purge_due_at > now()")

        async def sign_in() -> None:
            with contextlib.suppress(AppError):
                await server.sign_in()

        await asyncio.gather(server.purge(ledger), sign_in(), sign_in())
        tombstones = "FROM users WHERE status = 'purged'"
        assert await server.scalar(f"SELECT count(*) {tombstones}") == purged
        for table in ("refresh_tokens", "identities"):
            left = f"SELECT count(*) FROM {table} WHERE user_id IN (SELECT id {tombstones})"  # noqa: S608 -- fixed (CS-011)
            assert await server.scalar(left) == 0
    assert len(await ledger.entries()) == ROUNDS
