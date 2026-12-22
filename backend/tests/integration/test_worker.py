"""Event delivery on the real database: publishing, the consumer, the DLQ, the process."""

import asyncio
import contextlib
import logging
import os
import signal
import sys
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import ColumnElement, delete, func, literal_column, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.db import create_sessionmaker
from app.core.logging import JsonFormatter
from app.core.system.models import WorkerHeartbeat
from app.shared.events import DomainEvent, Message, publish
from app.shared.queues import DEAD_LETTER_QUEUES, Queue
from app.worker import process
from app.worker.alerts import Alerts
from app.worker.bounded import WorkerStuckError
from app.worker.consumer import Consumer
from app.worker.maintenance import check_queues, sweep_dead_letters
from app.worker.periodic import PeriodicRunner
from app.worker.registry import Handler, PeriodicTask, Registry
from app.worker.repository import WORKER_LOCK_KEY, queue_table
from app.worker.timing import Timing
from tests.helpers.database import BACKEND, Database
from tests.helpers.killer_worker import EXIT_CODE
from tests.helpers.messages import DoSomething, SomethingHappened
from tests.helpers.sentry import CapturingTransport
from tests.helpers.settings import make_settings, production_worker_values

PHONE = "+5511912345678"
type Sessions = async_sessionmaker[AsyncSession]

# Upper bound for things that normally take well under a second, on a busy machine too.
PATIENCE = 60

FAST = Timing(poll=0.01, worker_heartbeat=0.05, retry=0.05, shutdown_grace=0.2)


@pytest.fixture
async def sessions(app_engine: AsyncEngine) -> AsyncIterator[Sessions]:
    """Real transactions: the worker commits. Cleans up, because the database is shared."""
    sessionmaker = create_sessionmaker(app_engine)
    yield sessionmaker
    async with sessionmaker.begin() as session:
        for queue in Queue:
            await session.execute(delete(queue_table(queue)))
        # The app role cannot delete the heartbeat row, so make it as good as absent.
        await session.execute(text("UPDATE worker_heartbeat SET beat_at = '2000-01-01'"))


class Recorder:
    """A handler that remembers its calls and can be told to fail."""

    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.seen: list[Message] = []

    async def __call__(self, session: AsyncSession, message: Message) -> None:
        self.seen.append(message)
        if self.error:
            raise self.error


def consumer(
    sessions: Sessions,
    *handlers: Handler[Any],
    timing: Timing = FAST,
    of: type[Message] | None = None,
) -> Consumer:
    registry = Registry()
    for handler in handlers:
        registry.subscribe(of or SomethingHappened, handler)
    return Consumer(sessions, registry, timing)


async def send(sessions: Sessions, *messages: Message) -> None:
    async with sessions.begin() as session:
        await publish(session, messages)


async def rows(sessions: Sessions, queue: Queue) -> list[Any]:
    messages = queue_table(queue)
    hidden_for: ColumnElement[float] = literal_column(
        "extract(epoch FROM vt - clock_timestamp())::float"
    )
    async with sessions() as session:
        result = await session.execute(
            select(messages, hidden_for.label("hidden_for")).order_by(messages.c.msg_id)
        )
        return list(result)


async def change(
    sessions: Sessions, queue: Queue, msg_id: int | None = None, **values: Any
) -> None:
    """Stands in for time passing, or for a worker that died after reading."""
    messages = queue_table(queue)
    statement = update(messages).values(**values)
    if msg_id is not None:
        statement = statement.where(messages.c.msg_id == msg_id)
    async with sessions.begin() as session:
        await session.execute(statement)


def ago(**duration: int) -> datetime:
    return datetime.now(UTC) - timedelta(**duration)


def event() -> SomethingHappened:
    return SomethingHappened(thing_id=uuid.uuid7())


# --- Publishing ---


async def test_rolled_back_change_emits_nothing(sessions: Sessions) -> None:
    async with sessions() as session:
        await publish(session, [event()])
        inside = await session.scalar(text("SELECT count(*) FROM pgmq.q_domain_events"))
        await session.rollback()
    assert inside == 1
    assert await rows(sessions, Queue.DOMAIN_EVENTS) == []


async def test_committed_messages_reach_their_queue_in_order(sessions: Sessions) -> None:
    first, second, job = event(), event(), DoSomething(thing_id=uuid.uuid7())
    await send(sessions, first, job, second)
    bodies = [row.message for row in await rows(sessions, Queue.DOMAIN_EVENTS)]
    assert bodies == [first.to_queue(), second.to_queue()]
    assert [row.message for row in await rows(sessions, Queue.JOBS)] == [job.to_queue()]


# --- One message ---


async def test_success_deletes_the_message(sessions: Sessions) -> None:
    one, two = Recorder(), Recorder()
    sent = [event(), event()]
    await send(sessions, *sent)
    worker = consumer(sessions, one, two)
    assert [await worker.process_next(Queue.DOMAIN_EVENTS) for _ in range(3)] == [True, True, False]
    assert one.seen == two.seen == sent
    assert await rows(sessions, Queue.DOMAIN_EVENTS) == []


async def test_jobs_are_consumed_too(sessions: Sessions) -> None:
    job, handler = DoSomething(thing_id=uuid.uuid7()), Recorder()
    await send(sessions, job)
    assert await consumer(sessions, handler, of=DoSomething).process_next(Queue.JOBS)
    assert handler.seen == [job]


@pytest.mark.parametrize("fails", [False, True])
async def test_handler_work_is_committed_only_on_success(sessions: Sessions, fails: bool) -> None:
    async def handler(session: AsyncSession, message: SomethingHappened) -> None:
        await publish(session, [DoSomething(thing_id=message.thing_id)])
        if fails:
            raise RuntimeError

    await send(sessions, event())
    await consumer(sessions, handler).process_next(Queue.DOMAIN_EVENTS)
    assert len(await rows(sessions, Queue.JOBS)) == (0 if fails else 1)


async def test_poison_message_backs_off_and_goes_to_the_dlq(
    sessions: Sessions, caplog: pytest.LogCaptureFixture
) -> None:
    poison = event()
    bad, good = Recorder(RuntimeError(f"cannot call {PHONE}")), Recorder()
    await send(sessions, poison)
    worker = consumer(sessions, bad, good)

    delays = []
    for _ in range(5):
        assert await worker.process_next(Queue.DOMAIN_EVENTS)
        assert not await worker.process_next(Queue.DOMAIN_EVENTS), "hidden while it backs off"
        (row,) = await rows(sessions, Queue.DOMAIN_EVENTS)
        delays.append(row.hidden_for)
        assert await rows(sessions, Queue.DOMAIN_EVENTS_DLQ) == []
        await change(sessions, Queue.DOMAIN_EVENTS, vt=func.clock_timestamp())
    assert delays == pytest.approx([30, 120, 600, 1800, 1800], abs=5)
    assert len(bad.seen) == len(good.seen) == 5, "a failing handler does not stop the others"

    assert await worker.process_next(Queue.DOMAIN_EVENTS)
    assert len(bad.seen) == 5, "the sixth read only moves it"
    assert await rows(sessions, Queue.DOMAIN_EVENTS) == []
    (dead,) = await rows(sessions, Queue.DOMAIN_EVENTS_DLQ)
    assert dead.message == poison.to_queue(), "unchanged, so it can be replayed"
    assert dead.headers["last_error"].startswith("builtins.RuntimeError at test_worker.py:")
    assert dead.headers["handler"].endswith("Recorder")
    assert dead.headers["read_ct"] == 6
    assert dead.headers["failed_at"] > dead.headers["enqueued_at"]
    logs = "".join(JsonFormatter().format(record) for record in caplog.records)
    assert "RuntimeError" in logs
    assert PHONE not in f"{dead.headers}{logs}"


async def test_unknown_and_malformed_messages_are_retried_not_lost(sessions: Sessions) -> None:
    async with sessions.begin() as session:
        for body in (
            '{"type": "FromTheFuture", "data": {}}',
            '{"type": "SomethingHappened"}',
            "[]",
        ):
            await session.execute(
                text("SELECT pgmq.send('domain_events', CAST(:body AS jsonb))"), {"body": body}
            )
    worker = consumer(sessions, Recorder())
    while await worker.process_next(Queue.DOMAIN_EVENTS):
        pass
    found = await rows(sessions, Queue.DOMAIN_EVENTS)
    assert [row.headers["last_error"].split(" ")[0] for row in found] == [
        "app.worker.registry.UnknownMessageError",
        "pydantic_core._pydantic_core.ValidationError",
        "app.worker.registry.UnknownMessageError",
    ]
    assert all(row.hidden_for > 25 for row in found)


async def test_handler_past_the_visibility_timeout_is_not_redelivered(sessions: Sessions) -> None:
    timing = replace(FAST, visibility=2, visibility_heartbeat=0.3)
    redelivered = []

    async def slow(session: AsyncSession, message: SomethingHappened) -> None:
        await asyncio.sleep(2.2)
        redelivered.append(await consumer(sessions).process_next(Queue.DOMAIN_EVENTS))

    await send(sessions, event())
    assert await consumer(sessions, slow, timing=timing).process_next(Queue.DOMAIN_EVENTS)
    assert redelivered == [False]
    assert await rows(sessions, Queue.DOMAIN_EVENTS) == []


async def test_without_the_renewal_it_would_be_redelivered(sessions: Sessions) -> None:
    """Proves that the test above can fail."""
    timing = replace(FAST, visibility=1, visibility_heartbeat=60)
    redelivered = []

    async def slow(session: AsyncSession, message: SomethingHappened) -> None:
        await asyncio.sleep(1.1)
        redelivered.append(await consumer(sessions).process_next(Queue.DOMAIN_EVENTS))

    await send(sessions, event())
    await consumer(sessions, slow, timing=timing).process_next(Queue.DOMAIN_EVENTS)
    assert redelivered == [True]


async def test_hard_timeout_counts_as_a_failure(sessions: Sessions) -> None:
    async def stuck(session: AsyncSession, message: SomethingHappened) -> None:
        await asyncio.sleep(60)

    await send(sessions, event())
    await consumer(sessions, stuck, timing=replace(FAST, handler_timeout=0.05)).process_next(
        Queue.DOMAIN_EVENTS
    )
    (row,) = await rows(sessions, Queue.DOMAIN_EVENTS)
    assert row.headers["last_error"].startswith("builtins.TimeoutError")
    assert row.hidden_for == pytest.approx(30, abs=5)


async def test_leaked_cancellation_is_a_failure(sessions: Sessions) -> None:
    async def leaks(session: AsyncSession, message: SomethingHappened) -> None:
        raise asyncio.CancelledError

    other = Recorder()
    await send(sessions, event())
    assert await consumer(sessions, leaks, other).process_next(Queue.DOMAIN_EVENTS)
    (row,) = await rows(sessions, Queue.DOMAIN_EVENTS)
    assert row.headers["last_error"].startswith("app.worker.bounded.LeakedCancellationError")
    assert len(other.seen) == 1


# --- Periodic tasks ---


@pytest.mark.parametrize("queue", DEAD_LETTER_QUEUES)
async def test_sweeper_moves_only_messages_read_too_often(sessions: Sessions, queue: Queue) -> None:
    async with sessions.begin() as session:
        for _ in range(2):
            await session.execute(text("SELECT pgmq.send(:queue, '{}')"), {"queue": queue})
    # Still hidden and with no error recorded: the worker died while handling it.
    await change(sessions, queue, read_ct=5, enqueued_at=ago(days=30))
    first, second = await rows(sessions, queue)
    await change(sessions, queue, first.msg_id, read_ct=6, vt=ago(minutes=-1))

    async with sessions.begin() as session:
        await sweep_dead_letters(session)
    assert [row.msg_id for row in await rows(sessions, queue)] == [second.msg_id]
    (dead,) = await rows(sessions, DEAD_LETTER_QUEUES[queue])
    assert dead.headers["source_msg_id"] == first.msg_id
    assert dead.headers["last_error"] == "worker stopped while handling the message"


async def test_old_messages_and_dead_letters_only_alert(
    sessions: Sessions, transport: CapturingTransport
) -> None:
    alerts = Alerts()

    async def check() -> list[tuple[str, str]]:
        transport.events.clear()
        async with sessions.begin() as session:
            await check_queues(session, alerts)
        return [(e["logentry"]["message"], e["extra"]["queue"]) for e in transport.events]

    await send(sessions, event())
    await change(sessions, Queue.DOMAIN_EVENTS, enqueued_at=ago(minutes=14))
    assert await check() == []
    await change(sessions, Queue.DOMAIN_EVENTS, enqueued_at=ago(minutes=16))
    assert await check() == [("queue is too old", "domain_events")]
    assert await check() == [], "reported once, not every five minutes"
    assert len(await rows(sessions, Queue.DOMAIN_EVENTS)) == 1
    assert await rows(sessions, Queue.DOMAIN_EVENTS_DLQ) == []

    async with sessions.begin() as session:
        await session.execute(text("SELECT pgmq.send('jobs_dlq', '{}')"))
    assert await check() == [("dead-letter queue is not empty", "jobs_dlq")]


async def test_a_hanging_periodic_task_is_cut_off(
    sessions: Sessions, caplog: pytest.LogCaptureFixture
) -> None:
    ran = []

    async def hangs(session: AsyncSession) -> None:
        await asyncio.sleep(60)

    async def works(session: AsyncSession) -> None:
        ran.append(True)

    minute = timedelta(minutes=1)
    tasks = [PeriodicTask("hangs", minute, hangs), PeriodicTask("works", minute, works)]
    runner = PeriodicRunner(tasks, sessions, Alerts(), replace(FAST, handler_timeout=0.05))
    await asyncio.wait_for(runner.run_due(asyncio.Event()), PATIENCE)
    assert ran == [True]
    assert caplog.messages == ["periodic task failed"]


async def test_periodic_tasks_follow_their_interval_and_survive_failures(
    sessions: Sessions, caplog: pytest.LogCaptureFixture
) -> None:
    clock, ran = [0.0], []

    async def broken(session: AsyncSession) -> None:
        raise RuntimeError

    async def works(session: AsyncSession) -> None:
        ran.append(clock[0])
        await publish(session, [DoSomething(thing_id=uuid.uuid7())])

    tasks = [
        PeriodicTask("broken", timedelta(seconds=10), broken),
        PeriodicTask("works", timedelta(seconds=60), works),
    ]
    runner = PeriodicRunner(tasks, sessions, Alerts(), FAST, now=lambda: clock[0])
    for clock[0] in (0.0, 1.0, 59.0, 60.0, 61.0, 130.0):
        await runner.run_due(asyncio.Event())
    assert ran == [0.0, 60.0, 130.0]
    assert len(await rows(sessions, Queue.JOBS)) == 3, "the runner commits"
    failures = [r for r in caplog.records if r.message == "periodic task failed"]
    assert [r.levelno for r in failures] == [logging.ERROR] + [logging.WARNING] * 2


# --- The process ---


async def eventually(condition: Callable[[], Awaitable[bool]] | Callable[[], bool]) -> None:
    async with asyncio.timeout(PATIENCE):
        while True:
            result = condition()
            if result if isinstance(result, bool) else await result:
                return
            await asyncio.sleep(0.01)


@asynccontextmanager
async def running(
    database: Database, registry: Registry | None = None, timing: Timing = FAST
) -> AsyncIterator[asyncio.Task[None]]:
    stop = asyncio.Event()
    settings = make_settings(database_url=database.url("carona_app"))
    task = asyncio.create_task(process.run(settings, stop, registry or Registry(), timing))
    try:
        yield task
    finally:
        stop.set()
        await asyncio.wait_for(task, PATIENCE)


async def last_beat(sessions: Sessions) -> datetime | None:
    async with sessions() as session:
        return await session.scalar(select(WorkerHeartbeat.beat_at))


async def test_worker_handles_messages_one_at_a_time(
    database: Database, sessions: Sessions, caplog: pytest.LogCaptureFixture
) -> None:
    active, most, handled = 0, 0, 0

    async def handler(session: AsyncSession, message: DomainEvent | DoSomething) -> None:
        nonlocal active, most, handled
        active += 1
        most = max(most, active)
        await asyncio.sleep(0.02)
        active -= 1
        handled += 1

    registry = Registry()
    registry.subscribe(SomethingHappened, handler)
    registry.subscribe(DoSomething, handler)
    await send(sessions, *(event() for _ in range(5)), DoSomething(thing_id=uuid.uuid7()))
    with caplog.at_level("INFO"):
        async with running(database, registry):
            await eventually(lambda: handled == 6)
    assert most == 1
    assert caplog.messages[-1] == "worker stopped"


async def test_running_worker_runs_periodic_tasks_and_the_sweeper(
    database: Database, sessions: Sessions
) -> None:
    runs = 0

    async def count(session: AsyncSession) -> None:
        nonlocal runs
        runs += 1

    async def swept() -> bool:
        return len(await rows(sessions, Queue.JOBS_DLQ)) == 1

    registry = Registry()
    registry.every(timedelta(seconds=0.02), "count", count)
    async with running(database, registry, replace(FAST, maintenance=0.05)):
        await eventually(lambda: runs >= 3)
        await send(sessions, DoSomething(thing_id=uuid.uuid7()))
        await change(sessions, Queue.JOBS, read_ct=6, vt=ago(minutes=-10))
        await eventually(swept)


async def test_worker_beats_while_a_handler_runs(database: Database, sessions: Sessions) -> None:
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(session: AsyncSession, message: SomethingHappened) -> None:
        started.set()
        await release.wait()

    registry = Registry()
    registry.subscribe(SomethingHappened, slow)
    await send(sessions, event())
    async with running(database, registry):
        await asyncio.wait_for(started.wait(), PATIENCE)
        for _ in range(2):
            before = await last_beat(sessions)

            async def beats(before: datetime | None = before) -> bool:
                return await last_beat(sessions) != before

            await eventually(beats)
        release.set()


async def test_second_worker_is_refused_until_the_first_ends(
    database: Database, sessions: Sessions, caplog: pytest.LogCaptureFixture
) -> None:
    def times_ready() -> int:
        return caplog.messages.count("worker ready")

    with caplog.at_level("INFO"):
        async with running(database) as first:
            await eventually(lambda: times_ready() == 1)
            settings = make_settings(database_url=database.url("carona_app"))
            with pytest.raises(process.AnotherWorkerError):
                await process.run(settings, asyncio.Event(), Registry(), FAST)
            assert not first.done()
        async with running(database):
            await eventually(lambda: times_ready() == 2)


async def test_worker_recovers_when_the_database_drops_its_connections(
    database: Database, sessions: Sessions, caplog: pytest.LogCaptureFixture
) -> None:
    def times_ready() -> int:
        return caplog.messages.count("worker ready")

    handler = Recorder()
    registry = Registry()
    registry.subscribe(SomethingHappened, handler)
    with caplog.at_level("INFO"):
        async with running(database, registry):
            await eventually(lambda: times_ready() == 1)
            async with sessions.begin() as session:
                # Same role, so the app may end the worker's sessions.
                killed = await session.scalar(
                    text(
                        "SELECT count(pg_terminate_backend(pid)) FROM pg_locks"
                        " WHERE locktype = 'advisory' AND granted"
                    )
                )
            assert killed == 1
            await eventually(lambda: times_ready() == 2)
            await send(sessions, event())
            await eventually(lambda: len(handler.seen) == 1)


async def test_worker_waits_for_its_own_old_lock_after_an_interruption(
    database: Database,
    sessions: Sessions,
    app_engine: AsyncEngine,
    caplog: pytest.LogCaptureFixture,
) -> None:
    def times_ready() -> int:
        return caplog.messages.count("worker ready")

    with caplog.at_level("INFO"):
        async with running(database) as worker:
            await eventually(lambda: times_ready() == 1)
            async with app_engine.connect() as other:
                # Queues for the lock, so it gets it the moment the worker's session ends.
                lock = select(func.pg_advisory_xact_lock(WORKER_LOCK_KEY))
                waiting = asyncio.create_task(other.execute(lock))
                await asyncio.sleep(0.1)
                async with sessions.begin() as session:
                    await session.execute(
                        text(
                            "SELECT pg_terminate_backend(pid) FROM pg_locks"
                            " WHERE locktype = 'advisory' AND granted"
                        )
                    )
                await waiting
                await asyncio.sleep(0.4)
                assert not worker.done()
                assert times_ready() == 1
            await eventually(lambda: times_ready() == 2)


async def test_worker_gives_up_when_cancelled_work_does_not_end(
    database: Database, sessions: Sessions
) -> None:
    release = asyncio.Event()

    async def stubborn(session: AsyncSession, message: SomethingHappened) -> None:
        while not release.is_set():
            with contextlib.suppress(asyncio.CancelledError):
                await release.wait()

    registry = Registry()
    registry.subscribe(SomethingHappened, stubborn)
    await send(sessions, event())
    settings = make_settings(database_url=database.url("carona_app"))
    timing = replace(FAST, handler_timeout=0.05, cleanup=0.05)
    with pytest.raises(WorkerStuckError):
        await asyncio.wait_for(process.run(settings, asyncio.Event(), registry, timing), PATIENCE)
    release.set()


async def test_stop_does_not_wait_forever_for_a_handler(
    database: Database, sessions: Sessions
) -> None:
    started = asyncio.Event()

    async def endless(session: AsyncSession, message: SomethingHappened) -> None:
        started.set()
        await asyncio.sleep(60)

    registry = Registry()
    registry.subscribe(SomethingHappened, endless)
    await send(sessions, event())
    async with running(database, registry):
        await asyncio.wait_for(started.wait(), PATIENCE)
    (row,) = await rows(sessions, Queue.DOMAIN_EVENTS)
    assert (row.read_ct, row.headers) == (1, None), "not a failure: it is redelivered"


@asynccontextmanager
async def python(*arguments: str, **options: Any) -> AsyncIterator[asyncio.subprocess.Process]:
    """A child process that never outlives the test: it would keep the worker's lock."""
    child = await asyncio.create_subprocess_exec(
        sys.executable, *arguments, cwd=BACKEND, stdout=asyncio.subprocess.PIPE, **options
    )
    try:
        yield child
    finally:
        if child.returncode is None:
            child.kill()
            await child.wait()


async def test_message_that_kills_the_process_does_not_condemn_the_one_behind_it(
    database: Database, sessions: Sessions
) -> None:
    deadly, innocent = event(), event()
    await send(sessions, deadly, innocent)
    for kills in range(1, 6):
        url = database.url("carona_app")
        async with python("-m", "tests.helpers.killer_worker", url) as killed:
            assert await asyncio.wait_for(killed.wait(), PATIENCE) == EXIT_CODE
        reads = [row.read_ct for row in await rows(sessions, Queue.DOMAIN_EVENTS)]
        assert reads == [kills, 0], "the untried message is not charged"
        await change(sessions, Queue.DOMAIN_EVENTS, vt=func.clock_timestamp())

    handler = Recorder()
    worker = consumer(sessions, handler)
    while await worker.process_next(Queue.DOMAIN_EVENTS):
        pass
    assert handler.seen == [innocent]
    (dead,) = await rows(sessions, Queue.DOMAIN_EVENTS_DLQ)
    assert dead.message == deadly.to_queue()
    assert dead.headers["last_error"] == "worker stopped while handling the message"


async def test_entry_point_exit_codes(database: Database, sessions: Sessions) -> None:
    """`python -m app.worker` twice: the second exits with 1, SIGTERM ends the first with 0."""
    # As in production, and with none of the API's settings.
    env = {
        "PATH": os.environ["PATH"],
        **{name.upper(): value for name, value in production_worker_values().items()},
        "DATABASE_URL": database.url("carona_app"),
    }
    async with python("-m", "app.worker", env=env) as first:
        assert first.stdout is not None
        for line in (b"pushes are off", b"worker ready"):
            assert line in await asyncio.wait_for(first.stdout.readline(), PATIENCE)
        async with python("-m", "app.worker", env=env) as second:
            output, _ = await asyncio.wait_for(second.communicate(), PATIENCE)
        assert second.returncode == 1
        assert b"another worker is running" in output
        first.send_signal(signal.SIGTERM)
        assert await asyncio.wait_for(first.wait(), PATIENCE) == 0
