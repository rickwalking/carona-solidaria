"""Seed a phone, a name and coordinates everywhere, purge, restore a backup and replay: a
search of every store must find nothing (plan decision log, skeptical r4)."""

import logging
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import asyncpg
import pytest
from sqlalchemy import insert, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from alembic import command
from app import cli
from app.core.db import create_engine, create_sessionmaker
from app.core.logging import JsonFormatter
from app.core.purge_ledger import DirectoryPurgeLedger
from app.core.system.audit import Actor, AuditAction, AuditTarget, Change, record
from app.core.system.models import IdempotencyKey
from app.main import create_app
from app.modules.caronas.privacy import area_of
from app.modules.events.service import EventPublished
from app.modules.membership.models import (
    AdminSession,
    MemberBlock,
    MemberReport,
    MemberStatus,
    Role,
)
from app.modules.membership.service import DeletionTasks, MemberApproved
from app.modules.notifications.service import NotificationTasks
from app.personal_data import build_holders
from app.shared.geo import GeoPoint
from app.worker import subscriptions
from tests.helpers.api import NO_CONTENT, ONBOARDING, Api
from tests.helpers.database import DATABASE, Database
from tests.helpers.events import make_event
from tests.helpers.http import client_for
from tests.helpers.membership import make_member
from tests.helpers.personal_data import RIDES, add_ride, create_rides
from tests.helpers.providers import make_auth_settings, unreachable
from tests.helpers.push import FakePush, RecordingAlerts
from tests.helpers.sentry import CapturingTransport
from tests.helpers.server import access_token
from tests.helpers.settings import make_worker_settings

ADDRESS, BROWSER = "203.0.113.77", "CanaryBrowser/9"
NAME, PHONE, EMAIL = "Canária da Silva", "+5511987650123", "maria@example.com"
REPORT_TEXT = "Relato de segurança"
LAT, LNG = -23.561234, -46.655678
PUSH_TOKEN = "ExponentPushToken[canary-token]"  # noqa: S105 -- not a credential (CS-009)
BACKUP = "carona_backup"
HOUR = timedelta(hours=1)
HOLDERS = (*build_holders(), RIDES)


async def search(database: Database, name: str = DATABASE) -> dict[str, set[str]]:
    """Which tables hold which canaries, over every table and queue of the database."""
    connection = await asyncpg.connect(database.dsn("postgres").replace(DATABASE, name))
    try:
        area = area_of(GeoPoint(lat=LAT, lng=LNG))
        points = [
            await connection.fetchval(
                "SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography::text", lng, lat
            )
            for lat, lng in ((LAT, LNG), (area.lat, area.lng))
        ]
        canaries = [NAME, PHONE, PHONE[3:], EMAIL, str(LAT), str(LNG), *points, "subject-1"]
        canaries += [ADDRESS, BROWSER, PUSH_TOKEN]
        tables = await connection.fetch(
            "SELECT oid::regclass::text AS name FROM pg_class WHERE relkind IN ('r', 'p')"
            " AND relnamespace IN ('public'::regnamespace, 'pgmq'::regnamespace)"
        )
        found: dict[str, set[str]] = {}
        for table in tables:
            for canary in canaries:
                query = f"SELECT count(*) FROM {table['name']} t WHERE strpos(t::text, $1) > 0"  # noqa: S608 -- names from pg_class (CS-011)
                if await connection.fetchval(query, canary):
                    found.setdefault(table["name"], set()).add(canary)
        return found
    finally:
        await connection.close()


async def count_sessions(database: Database) -> int:
    connection = await asyncpg.connect(database.dsn("postgres"))
    try:
        return int(await connection.fetchval("SELECT count(*) FROM admin_sessions"))
    finally:
        await connection.close()


async def safety(api: Api, member_id: uuid.UUID) -> None:
    """Blocks both ways, and a report that the member filed (CS-010). Its text stays after the
    purge, linked to the tombstone (ADR 0009), so it holds no canary."""
    other = make_member(api.clock.now())
    api.session.add(other)
    await api.session.flush()
    for blocker, blocked in ((member_id, other.id), (other.id, member_id)):
        api.session.add(
            MemberBlock(blocker_id=blocker, blocked_id=blocked, created_at=api.clock.now())
        )
    await api.session.execute(
        insert(MemberReport).values(
            id=uuid.uuid7(),
            reporter_id=member_id,
            reported_id=other.id,
            is_test=False,
            reason="harassment",
            details=REPORT_TEXT,
            status="open",
            created_at=api.clock.now(),
        )
    )
    await api.session.commit()


async def safety_rows(database: Database, name: str = DATABASE) -> tuple[int, list[str]]:
    """Blocks left, and the texts of the reports."""
    connection = await asyncpg.connect(database.dsn("postgres").replace(DATABASE, name))
    try:
        blocks = int(await connection.fetchval("SELECT count(*) FROM member_blocks"))
        texts = [r["details"] for r in await connection.fetch("SELECT details FROM member_reports")]
        return blocks, texts
    finally:
        await connection.close()


async def notices_left(database: Database, name: str = DATABASE) -> list[int]:
    """These rows hold ids alone, which no search finds. They tell what happened to whom."""
    connection = await asyncpg.connect(database.dsn("postgres").replace(DATABASE, name))
    tables = ("device_tokens", "notifications_inbox", "waiting_notices", "notification_deliveries")
    counts = "SELECT count(*) FROM {} WHERE {} = (SELECT id FROM users WHERE status = 'purged')"
    try:
        owner = ("user_id", "user_id", "recipient_id", "recipient_id")
        return [
            await connection.fetchval(counts.format(table, column))
            for table, column in zip(tables, owner, strict=True)
        ]
    finally:
        await connection.close()


async def ride(api: Api, token: str) -> None:
    """The canaries in every column of the caronas tables that can hold them."""
    now = api.clock.now()
    driver = make_member(now)
    api.session.add(driver)
    await api.session.flush()
    event = make_event(now, driver.id)
    event.venue_point = GeoPoint(lat=LAT, lng=LNG - 0.1)
    api.session.add(event)
    await api.session.commit()
    point, texts = {"lat": LAT, "lng": LNG}, f"{NAME} {PHONE}"

    def offer(departure_at: datetime, direction: str) -> dict[str, Any]:
        return {
            "departure_at": departure_at.isoformat(),
            "direction": direction,
            "seats_total": 3,
            "vehicle_description": "Gol prata",
        }

    events = f"/events/{event.id}"
    back = await _create(
        api,
        f"{events}/offers",
        access_token(api.app, driver),
        offer(event.ends_at, "from_event")
        | {"origin_point": {"lat": event.venue_point.lat, "lng": event.venue_point.lng}},
    )
    assert (await api.call("PUT", "/me/location", token, {"point": point})).status_code == 200
    mine = offer(event.starts_at - HOUR, "to_event") | {"vehicle_description": texts}
    await _create(api, f"{events}/offers", token, mine | {"notes": texts, "origin_point": point})
    wanted = {"direction": "from_event", "notes": texts, "pickup_point": point}
    await _create(api, f"{events}/requests", token, wanted)
    seat = {"direction": "from_event", "seats": 1, "pickup_point": point}
    await _create(api, f"/offers/{back}/bookings", token, seat)
    # The centre of a search is stored nowhere, and logged nowhere.
    for kind in ("offers", "requests"):
        path = f"{events}/{kind}/nearby?lat={LAT}&lng={LNG}&radius_m=10000"
        assert (await api.call("GET", path, token)).status_code == 200


async def told(api: Api, token: str, member_id: uuid.UUID) -> None:
    """A phone, and a notice in every state that is stored."""
    phone = {"expo_push_token": PUSH_TOKEN, "platform": "ios"}
    assert (await api.call("POST", "/me/devices", token, phone)).status_code == NO_CONTENT
    tasks = NotificationTasks(FakePush(), RecordingAlerts(), api.clock)
    await tasks.on_member_approved(api.session, MemberApproved(member_id=member_id))
    event_id = await api.session.scalar(text("SELECT id FROM church_events"))
    await tasks.on_event_published(api.session, EventPublished(church_event_id=event_id))
    await api.session.commit()


async def _create(api: Api, path: str, token: str, body: dict[str, Any]) -> str:
    response = await api.call("POST", path, token, body)
    assert response.status_code == 201, response.text
    return str(response.json()["id"])


async def back_up(database: Database) -> None:
    connection = await asyncpg.connect(database.dsn("postgres").replace(DATABASE, "postgres"))
    try:
        await connection.execute(f"CREATE DATABASE {BACKUP} TEMPLATE {DATABASE}")
    finally:
        await connection.close()


@contextmanager
def everything_logged(caplog: pytest.LogCaptureFixture) -> Iterator[list[str]]:
    """What the processes would write to stdout."""
    lines: list[str] = []
    with caplog.at_level(logging.DEBUG, logger="app"):
        yield lines
    formatter = JsonFormatter()
    lines += [formatter.format(record) for record in caplog.records if record.name[:3] == "app"]


@pytest.fixture
def migrated(empty_database: Database) -> Database:
    command.upgrade(empty_database.alembic_config(), "head")
    return empty_database


async def test_nothing_personal_survives_the_purge_or_a_restored_backup(
    migrated: Database,
    tmp_path: Path,
    transport: CapturingTransport,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    owner = create_async_engine(migrated.url("carona_owner"))
    async with owner.begin() as connection:
        await create_rides(connection)
    await owner.dispose()
    settings = make_auth_settings(database_url=migrated.url("carona_app"))
    engine = create_engine(settings)
    sessions = create_sessionmaker(engine)
    ledger = DirectoryPurgeLedger(tmp_path)

    async def sign_up(api: Api) -> dict[str, str]:
        session = await api.apple_sign_in()
        body = ONBOARDING | {"name": NAME, "phone": PHONE}
        token = session["access_token"]
        assert (await api.call("POST", "/auth/onboarding", token, body)).status_code == 200
        member = await api.member(session)
        member.status = MemberStatus.APPROVED
        await add_ride(api.session, member.id, LAT, LNG)
        await api.session.execute(
            insert(IdempotencyKey).values(
                user_id=member.id,
                key="key-1",
                request_hash=b"",
                response_status=200,
                response_body={"phone": PHONE},
            )
        )
        # As a coordinator, the member also leaves an address and a browser behind.
        now, browser = api.clock.now(), Actor(member.id, ADDRESS, BROWSER)
        member.role = Role.COORDINATOR
        api.session.add(AdminSession.open(member.id, b"console", now, now))
        await record(
            api.session,
            browser,
            Change(AuditAction.SIGNED_IN, AuditTarget.MEMBER, member.id),
            now,
        )
        await api.session.commit()
        await ride(api, token)
        await told(api, token, member.id)
        await safety(api, member.id)
        return session

    async def leave(api: Api, db: AsyncSession, session: dict[str, str]) -> None:
        token = session["access_token"]
        exported = await api.call("GET", "/me/export", token)
        assert str(LAT) in exported.text
        (answer,) = exported.json()["other"]["recent_requests"]["answers"]
        assert (answer["status"], answer["body"]) == (200, {"phone": PHONE})
        assert exported.json()["other"]["admin_actions"]["actions"][0]["ip"] == ADDRESS
        assert len(exported.json()["other"]["admin_sessions"]["sessions"]) == 1
        caronas = exported.json()["other"]["caronas"]
        assert [len(caronas[kind]) for kind in ("offers", "requests", "bookings")] == [1, 1, 1]
        notices = exported.json()["other"]["notifications"]
        assert {kind: len(rows) for kind, rows in notices.items()} == dict.fromkeys(
            ("devices", "inbox", "waiting", "pushes"), 1
        )
        assert PUSH_TOKEN not in exported.text
        assert (await api.call("DELETE", "/me", token)).status_code == NO_CONTENT
        # Apple stays down, so that the dead letters and Sentry get something too.
        api.providers.outage = unreachable
        tasks = DeletionTasks(HOLDERS, api.app.state.auth.apple, ledger, None, api.clock)
        for hours in (0, 1, 3, 8, 15, 24, 40, 60):
            api.clock.current = started + hours * HOUR
            await tasks.run_due_steps(db)
        api.clock.current = started + 30 * 24 * HOUR
        await tasks.purge_due_accounts(db)

    app = create_app(settings)
    app.state.personal_data = HOLDERS
    with everything_logged(caplog) as logs:
        async with sessions() as db, client_for(app) as client:
            api = Api(app, client, db)
            started = api.clock.now()
            session = await sign_up(api)
        await engine.dispose()
        seeded = await search(migrated)
        holding = {"users", "identities", "planted_rides", "idempotency_keys", "admin_audit_log"}
        holding |= {"member_locations", "ride_offers", "ride_requests", "bookings", "device_tokens"}
        assert holding <= set(seeded), "the search works"
        # Exact point and area, in every table that has both.
        for table in ("member_locations", "ride_offers", "ride_requests", "bookings"):
            assert len([c for c in seeded[table] if c.startswith("0101")]) == 2, table
        await back_up(migrated)

        app = create_app(settings)
        app.state.personal_data = HOLDERS
        async with sessions() as db, client_for(app) as client:
            api.app, api.client, api.session = app, client, db
            api.reset_limits()
            await leave(api, db, session)
            dead_letters = await db.scalar(text("SELECT count(*) FROM pgmq.q_jobs_dlq"))
        await engine.dispose()

        assert dead_letters == 1
        assert await search(migrated) == {}
        assert await safety_rows(migrated) == (0, [REPORT_TEXT])
        assert await count_sessions(migrated) == 0
        assert await notices_left(migrated) == [0, 0, 0, 0]

        # The backup is from before the request, so it still has everything.
        assert await search(migrated, BACKUP) == seeded
        monkeypatch.setattr(subscriptions, "build_holders", lambda: HOLDERS)
        url = migrated.url("carona_app").replace(DATABASE, BACKUP)
        await cli.replay_purges(make_worker_settings(database_url=url, purge_ledger_dir=tmp_path))
        assert await search(migrated, BACKUP) == {}
        assert await notices_left(migrated, BACKUP) == [0, 0, 0, 0]
        assert await safety_rows(migrated, BACKUP) == (0, [REPORT_TEXT])

    assert any("purges replayed" in line for line in logs)
    assert transport.events, "the dead letter reached Sentry"
    outside = "\n".join([*logs, *map(str, transport.events)])
    outside += "".join(entry.name + entry.body().decode() for entry in await ledger.entries())
    personal = (NAME, PHONE, PHONE[3:], EMAIL, "subject-1", ADDRESS, BROWSER, PUSH_TOKEN)
    for canary in (*personal, str(LAT), str(LNG)):
        assert canary not in outside
