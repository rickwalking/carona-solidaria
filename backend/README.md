# Backend

FastAPI service and worker for Carona Solidária. See `CLAUDE.md` for the rules.

| Path          | What                                                                    |
| ------------- | ----------------------------------------------------------------------- |
| `app/core`    | Settings, database session, errors, logging, Sentry, sign-in providers, access tokens, rate limits, pagination, `Idempotency-Key`, purge ledger, `/health`, `/ready`, `/config` |
| `app/shared`  | Shared kernel: ids, clock, `GeoPoint`, ORM base, queue names, events and `publish` |
| `app/worker`  | Worker: queue consumer, dead letters, periodic tasks, heartbeat (`python -m app.worker`) |
| `app/modules` | Bounded contexts. `membership`: sign-in, sessions, onboarding, consents, the approval gate, account deletion and export. `events`: church events and the guard for rides. `caronas`: ride offers, requests and bookings. `notifications`: devices, pushes and the inbox |
| `app/web`     | Public pages: `/privacy`, `/terms`, `/account-deletion`                  |
| `app/cli.py`  | Maintenance commands: `python -m app.cli replay-purges`                 |
| `alembic/`    | Migrations, run as the `carona_owner` role                              |
| `docker/db`   | Database image: PostgreSQL 18, PostGIS, pgmq, btree_gist, and the roles |

## Run it

From the repo root, `make dev` starts the database, applies the migrations and starts the
API and the worker:

```sh
curl http://127.0.0.1:8420/health
curl http://127.0.0.1:8420/ready
curl http://127.0.0.1:8420/api/v1/config
```

Ports and settings are documented in `.env.example`; put overrides in `.env`.

## Migrations

`MIGRATION_DATABASE_URL` is the owner role's connection (see `.env.example`):

```sh
uv run alembic revision --autogenerate -m "add users"   # then review it by hand
uv run alembic upgrade head
```

## Restoring a backup

A backup can hold accounts that were purged after it was made. Before the API or the worker
starts on a restored database, run this with the worker's settings:

```sh
python -m app.cli replay-purges
```

It purges every account in the purge ledger again, and the deletions that are due. It exits
with an error if it cannot read the whole ledger or purge an account; running it again is safe.
One case is left to the worker: a pending account that expired less than 48 hours ago and still
waits for Apple (logged as `purge waits for a step`).

## Tests

`uv run pytest tests/unit` needs nothing else. `uv run pytest tests` also needs Docker: it
builds the database image and starts its own containers.
