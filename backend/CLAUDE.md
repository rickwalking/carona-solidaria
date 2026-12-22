# Backend rules (FastAPI, Python 3.14)

Adds to the root `CLAUDE.md` (the 13 rules apply here unchanged). Plan: sections 4, 4b, 5,
6 and 7 of `_bmad-output/arch/CS-000.arch-plan.md`; ADRs 0002, 0004–0009, 0011, 0013.

## Tooling

- Python 3.14 managed by **uv** (`backend/.python-version`, `uv.lock` committed). Use
  `uv run --locked ...`; never `pip install`. Adding a runtime dependency needs approval
  (root rule 9); dev tools go in the `dev` dependency group.
- Gates (from the repo root): `scripts/ci/gates.sh fast backend` /
  `scripts/ci/gates.sh full backend`. They run `ruff check`, `ruff format --check`,
  `mypy --strict`, `lint-imports`, pytest, coverage (85% overall; 100% on
  `app/modules/membership/deps.py`, home of `get_approved_user` (it must not be defined anywhere else), and on
  `app/modules/caronas/privacy.py`, the grid and reveal rules) and pip-audit. Those two
  paths are fixed: once the context directory exists, the gate fails if the file is missing.
- Ruff includes the bandit (`S`) rules. Relative imports are banned; import from `app.`.

## Layout and layering

- `app/main.py` exposes `create_app() -> FastAPI` (the app factory). `make contract`
  imports it to write `contract/openapi.json`; keep it import-safe (no I/O at import).
- `app/core` (settings, DB session, security, errors, logging), `app/shared` (DDD kernel),
  `app/modules/{membership,events,caronas,notifications}` (bounded contexts), `app/admin`,
  `app/web` (public pages), `app/cli.py` (maintenance commands), `app/personal_data.py`.
- Inside a module: router → service → repository. Routers hold no business logic.
  Repositories are the only place that touches SQLAlchemy queries and PostGIS functions.
- SQLAlchemy models are the aggregates: behavior methods enforce invariants. Aggregate
  code never uses the session or runs queries (import-linter enforces it).
- A context never imports another context's `models` or `repository`; it calls the other
  context's service. import-linter contracts live in `pyproject.toml` and only grow.

## Async and database

- SQLAlchemy 2.1 async with asyncpg. One `AsyncSession` per request, injected through a
  dependency; never create sessions in services or keep them in module globals.
- Mutations that guard rides go through `acquire_ride_guards()` (row locks in the fixed
  order event → users by id → offer). Never read a guard row without its lock.
- IDs are UUIDv7 (`uuid.uuid7()`). Timestamps are timezone-aware UTC (ruff `DTZ`).
- Schema changes only through Alembic migrations, reviewed by hand, with a working
  downgrade. The app role never writes `event_commitments` (ADR-0011).
- Two roles: `carona_owner` runs Alembic and owns everything; `carona_app` (API, worker)
  has no DDL and **no default privileges**. A migration that creates a table must also
  `GRANT` the app role exactly what it needs, and `GRANT EXECUTE` on functions it calls.
  Extensions that need a superuser go in `docker/db/initdb`; trusted ones (`citext`) are
  created by the migration that needs them, so existing databases get them too.
- `alembic/env.py` imports every `app/modules/*/models.py` and `app/core/system/models.py`, so autogenerate sees new tables.
- `GeoPointType` creates no index; declare the GiST `Index` on the model. A `GeoPoint` passed to a spatial function needs its type: `literal(p, GeoPointType())`.

## API

- Prefix `/api/v1`. Errors are RFC 9457 problem+json with a stable `type` code; messages
  are codes, not pt-BR text.
- Pydantic v2 schemas are named `<Thing>Create`, `<Thing>Update`, `<Thing>Read` (and
  `<Thing>Public` for privacy-reduced views). Response schemas exclude exact points by
  default; only the reveal schema carries them.
- Every member route depends on `get_approved_user`; the structural route test fails on
  any route outside the allowlist that does not. The allowlist (`PUBLIC_ROUTES` in
  `tests/helpers/route_gate.py`) holds exact routes that exist; plan section 7 names the
  only ones that may be added without an ADR.
- Every member mutation uses `route_class=IdempotentRoute` and `Depends(guard_mutation)`; a
  structural test fails without them. See "Member mutations" below.
- Lists return `Page[T]` with an opaque `Cursor` (`app/core/pagination.py`).
- Raise an `AppError` subclass (`status`, `code`) from services; never `HTTPException` with
  text. Document it in the route with `problem_doc(...)`.

## Logging, events, PII

- Structured JSON logs with request id; IDs only. Never log coordinates, phones, emails,
  names or tokens. Sentry: `send_default_pii=False` plus the `before_send` scrubber.
  Stay on sentry-sdk 2.x: 3.x removed that option and collects personal data by default.
- Pass IDs through `extra={...}`. Exception messages are never logged, only types and stack.
- The scrubber errs on the safe side: it also redacts 10+ digit integers and floats with 4+
  decimals. Log timestamps as ISO strings and round durations.
- Domain event / pgmq payloads carry IDs and enums only; handlers reload current state.

## Publishing and handling events (`app/shared/events.py`, `app/worker`; ADR 0008)

```python
# modules/caronas/events.py
class BookingAccepted(DomainEvent):  # or Job, for work to run later
    booking_id: uuid.UUID  # only uuid.UUID, StrEnum, or either one `| None`


# modules/caronas/models.py: the aggregate, `class RideOffer(RecordsEvents, ...)`, records it
self.record_event(BookingAccepted(booking_id=booking.id))

# modules/caronas/service.py: publish in the same transaction, before the commit
await publish(self._session, offer.pull_events())
await self._session.commit()


# modules/notifications/service.py
async def on_booking_accepted(session: AsyncSession, event: BookingAccepted) -> None: ...


# app/worker/subscriptions.py: the only place that registers handlers and periodic tasks
registry.subscribe(caronas.BookingAccepted, notifications.on_booking_accepted)
registry.every(timedelta(minutes=5), "expire-pending-bookings", caronas.expire_pending)
```

- `events.py` is private to its context: re-export the event from `service.py` (`__all__`).
- **Handlers must be idempotent**, keyed on `event.event_id`: if one handler of an event fails,
  all of them run again. Periodic tasks too: each also runs when the worker starts.
- Handlers and tasks get their own session. The worker commits it when they return; they may
  also commit earlier. They have 5 minutes, and must not block the event loop or swallow
  `CancelledError`: work that does not end when cancelled makes the worker exit.
- A type without a handler is retried and then dead-lettered, so register the handler in the
  release that starts publishing. New fields must be optional: old messages may be queued.
- Retries wait 30 s, 2 min, 10 min, 30 min, 30 min; the 6th read moves the message to the DLQ,
  with the body unchanged and `last_error`, `handler`, `failed_at` in the headers.
- An `ERROR` log record is a Sentry event. For a condition that lasts, use `Alerts`.

## Personal data: export and deletion (`membership/service.py`; ADR 0009)

A context that keeps anything about a member describes it once, as a `PersonalData`:

```python
# modules/caronas/service.py
PERSONAL_DATA = PersonalData(
    name="caronas",  # section of GET /me/export, and the step's name in `deletion_steps`
    export=export_rides,  # (session, member_id) -> JSON; exact points included, it is theirs
    purge=purge_rides,  # day 30: null the points and texts, delete what is only the member's
    on_deletion_requested=cancel_rides,  # optional; at once: cancel, publish the events
    must_recognize=has_open_reports,  # optional; True keeps the peppered sign-in hashes
)

# app/personal_data.py: the one list that the API, the worker and the CLI read
return (RECENT_REQUESTS, ADMIN_SESSIONS, AUDIT_LOG, events.PERSONAL_DATA, caronas.PERSONAL_DATA)
```

- **Every hook can run again**, also after it succeeded, and never commits or rolls back.
- `on_deletion_requested` runs in its own transaction with nothing locked, so it takes the ride
  guards in their usual order. Each try has 30 seconds, and 8 tries fit in 48 h; then the step
  is `failed`, the job is in `jobs_dlq` and an `ERROR` is logged. Replaying the job starts the
  tries again. If the member restores the account while it runs, it is rolled back.
- `purge` runs in the purge's transaction, which already holds the member's row: never lock an
  event there. An error in one hook undoes the whole purge of that member, and the hourly task
  tries again. It must not rely on `on_deletion_requested` having worked, and after a restored
  backup it runs for a member in any status.
- Network calls belong in `on_deletion_requested`, never in `purge`.
- The database refuses a tombstone with a name, phone, birth date or email. Add new personal
  columns of `users` to `Member.become_tombstone` and to the `tombstone` check constraint.
- Add the context's canaries to `tests/integration/test_canary.py`, which searches every table,
  queue, log line and Sentry event after a purge and after a replay on a restored backup.
- An account that goes back to `pending` needs a new `pending_since`, or it is purged at once.
  `rejected_at` is set exactly while the standing is `rejected`; the account is purged a year later.
- Status checks use `status`; a rule that must survive a restore uses `Member.standing`.

## Member mutations (`app/core/system/idempotency.py`, `membership/deps.py`)

```python
router = APIRouter(prefix="/offers", route_class=IdempotentRoute)


@router.post("", dependencies=[Depends(guard_mutation)])  # gate, 60/min per member, key
```

- With an `Idempotency-Key`, the key, the change and the answer commit in one transaction:
  `commit()` in a service only releases a savepoint. Do no slow or external work in there.
- A repetition waits up to 5 s for the first request, then gets its answer (`Idempotency-Replayed`).
  Still running → 503 `request-in-progress`; same key, other request → 422
  `idempotency-key-reused`. The app keeps its key on a 5xx and drops it on a 4xx.
- Only success is stored, for 24 h. An error frees the key; a 5xx also undoes the change.
- The key's foreign key holds `FOR KEY SHARE` on the member. Lock members with `FOR NO KEY UPDATE`
  (as `lock_member` does), never `FOR UPDATE`, or two members blocking each other can deadlock.
- `/auth` and `/me` do not use it: their answers hold tokens or profile data, which must not be
  stored, and their mutations are safe to repeat or have their own reuse rule. They ignore the
  header. Every `/me` mutation depends on
  `limit_mutations` alone (a test checks it).
- `PUT /me/location` and `POST /me/inbox/read` are the exceptions under `/me`: only approved
  members reach them, so they use `guard_mutation` like every gated mutation. The answer of the
  first has the 500 m area, never the exact point.
- Ride mutations go through `CaronasService.acquire_ride_guards`, inside `CaronasRepository.run`
  (which runs a change again, once, if it lost a race). It calls `EventsService.require_open`
  first and checks the members' status under their lock. Lock order: event, members by id,
  requests by id, offers by id. The clean-up handlers skip the event and keep the rest.
- After the event has ended, only leaving a ride with a way back is possible, for 24 h (`grace`,
  `_check_can_end`).
- Seats have one rule, `RideOffer._check_room`. Never count seats anywhere else.

## Location privacy (`caronas/privacy.py`; ADR 0005)

- A query about **other people's rides** uses `*_area_point`, never an exact point, not even in a
  filter or an order. The limits of a search are in `privacy.py`.
- Leave hidden people out (`MemberDirectory.visible_to`) before you count, limit or store anything.
- Exact points leave through `CaronasService.reveal` only (and the member's own export). A new
  exact column of a ride also goes in `_EXACT_POINTS`, which the retention and the nightly check use.
- `forget_exact_points` decides by the row's own status and the end of the event. A new status or
  a new use of a point must be added to it, and to `test_no_status_outlives_the_event`.

## Admin console (`app/admin`; ADR 0013)

```python
class MembersView(BaseView):
    @page("/members")  # shows something; `admin_only=True` for admins
    async def members(self, ctx: Context) -> Response: ...

    # A fresh sign-in is for high-impact actions. `back` is where the browser goes afterwards.
    @action("/members/{member_id:uuid}/suspend", back=MEMBER, fresh=True)
    async def suspend(self, ctx: Context) -> Change:
        return await ctx.membership.suspend(_member_id(ctx), ctx.operator.id)
```

- Every route uses `@page` or `@action`; never SQLAdmin's `ModelView` or a bare `expose`. The
  structural test (`tests/integration/test_admin_gate.py`) calls every route without a session,
  and keeps exact lists of what is open, needs no fresh sign-in, or is for admins only.
- An action calls one domain service, which returns a `Change`. The action and its audit row are
  committed together: `commit()` in the service only releases a savepoint.
- The sender of a form decides when its body ends, so the caller is read again after the body, and
  once more under the member's lock before the commit. Read a form from `request.state.form`.
- The rules live in the aggregate (`Member.check_managed_by`): nobody acts on themselves, and
  coordinators and admins answer to admins only. The console adds none of its own.
- `admin_audit_log` takes enums, numbers and flags under allowlisted names (`core/system/audit.py`).
  Anything else raises, and undoes the action. The app role cannot update an entry's content.
- Personal data stays out of URLs (search is a POST), and is shown only where it helps to decide.
- Whatever takes power away from a member calls `revoke_all_sessions`.
- Texts are keys of `texts.pt-BR.json`. There is no JavaScript, and the CSP allows none.

## Notices: push and inbox (`app/modules/notifications`; ADR 0008)

To tell members about something new:

1. Add a `NoticeKind`, with its `Category` and `RefType` (`models.py`). Kinds are plain text in
   the database, so there is no migration.
2. Add its generic text to `app/core/texts/push.pt-BR.json`: no names, places, times or numbers
   (only a reminder says how long is left).
   A test refuses anything else. The app has its own text for the inbox item.
3. Add a handler to `NotificationTasks` that builds `Notice`s and calls `Courier.tell` (inbox and
   push), and register it in `subscribe_notifications`.

- `Courier` is the only way to a push. It checks cohort, status, blocks and preferences at that
  moment. Set `counterpart_id` if the notice must not arrive once the two have blocked each other.
- `source_id` makes repeats harmless: the message's `event_id`, or a UUIDv5 of what a periodic
  task derives. The same source never reaches the same member twice.
- `Courier.tell` and `send_push` **commit**: the claim must be stored before the push leaves. Do
  everything that belongs to the same transaction before you call them, and nothing after.
- Ride reminders (CS-012): 2 hours, 1 hour and 30 minutes before (`REMINDER_STEPS` in `models.py`,
  with the rules next to it). `Courier.due_reminders` derives them every minute and is asked again
  before every push. Each arrives at most once (`Delivery.may_repeat`), its text says how long is
  left only if that is true at that moment, and a ride has one row in the inbox.
- Transactional pushes can arrive twice; the others can be lost. Discovery and announcements go
  through `add_waiting`, never straight to `Courier`.
- Tests use `FakePush` and `Notices` (`tests/helpers`). Nothing is ever pushed for real.

## Tests

- `tests/unit`: pure services and policies with fake repositories. Written first.
- `tests/integration`: httpx `AsyncClient` against our own DB image (PG18 + PostGIS +
  pgmq) through testcontainers, savepoint rollback per test. No SQLite, ever. The same
  testcontainers setup runs in CI (GitHub runners have Docker), so there is no separate
  CI service container.
- `tests/integration/test_migrations.py` is the Alembic round trip (`upgrade head` →
  `alembic check` → `downgrade -1` → `upgrade head`) on a fresh DB. `gates.sh full` fails
  if Alembic is configured and this file is missing.
- The gates run every test under `tests/` with their own pytest collection flags and
  coverage settings (`scripts/ci/coverage.rc`, statement + branch). Every committed
  `test_*.py` must be collected, or the gate fails.
- `scripts/ci/check_tool_config.py` enforces that `pyproject.toml` only tightens the tools.
  Settings are allowlisted: no ruff excludes, ignores or `extend`; mypy stays `strict` with
  `files` including `app` and `tests` (overrides may only ignore missing imports of
  third-party packages); no pytest collection settings or plugin entry points; no
  `[tool.coverage]`; import-linter contracts may only be added; no override files
  (`ruff.toml`, `mypy.ini`, `setup.cfg`, ...).
- It also scans the sources: conftest/test code may implement only the `pytest_addoption`
  and `pytest_generate_tests` hooks and must not load plugins via `pytest_plugins`;
  skip/skipif/xfail/importorskip need a reason linking a story, ADR, issue or URL (and
  `xfail_strict` is on); no `*.pyi` stubs under `app/` or `tests/`; every inline
  suppression (`type: ignore`, `noqa`, `pragma: no cover`, `# mypy:`) needs a linked
  reason on the same line (`CS-###`, `ADR-####`, an issue `#123` or a URL); every directory
  under `app/` needs an `__init__.py`; Python files under `tests/` are `test_*.py`,
  `conftest.py`, `__init__.py`, or live under `helpers/`, `fixtures/`, `factories/` or
  `support/`.
- No `pytest.skip`/`xfail` without a linked reason (enforced by the gates); `xfail_strict` is on.
