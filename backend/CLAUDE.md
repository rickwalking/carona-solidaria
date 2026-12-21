# Backend rules (FastAPI, Python 3.14)

Adds to the root `CLAUDE.md` (the 13 rules apply here unchanged). Plan: sections 4, 4b, 5,
6 and 7 of `_bmad-output/arch/CS-000.arch-plan.md`; ADRs 0002, 0004–0008, 0011.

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
  `app/modules/{membership,events,caronas,notifications}` (bounded contexts), `app/admin`.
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
- Only success is stored, for 24 h. An error frees the key; a crash also undoes the change.
- The key's foreign key holds `FOR KEY SHARE` on the member. Lock members with `FOR NO KEY UPDATE`
  (as `lock_member` does), never `FOR UPDATE`, or two members blocking each other can deadlock.
- `/auth` and `/me` do not use it: their answers hold tokens or profile data, which must not be
  stored, and their mutations are safe to repeat or have their own reuse rule. They ignore the
  header. `limit_mutations` alone fits a `/me` mutation.
- Ride mutations call `EventsService.require_open(event_id, is_test=member.is_test)` first.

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
