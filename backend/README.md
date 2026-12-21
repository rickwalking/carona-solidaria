# Backend

FastAPI service and worker for Carona Solidária. See `CLAUDE.md` for the rules.

| Path          | What                                                                    |
| ------------- | ----------------------------------------------------------------------- |
| `app/core`    | Settings, database session, errors, logging, Sentry, sign-in providers, access tokens, rate limits, pagination, `Idempotency-Key`, `/health`, `/ready`, `/config` |
| `app/shared`  | Shared kernel: ids, clock, `GeoPoint`, ORM base, queue names, events and `publish` |
| `app/worker`  | Worker: queue consumer, dead letters, periodic tasks, heartbeat (`python -m app.worker`) |
| `app/modules` | Bounded contexts. `membership`: sign-in, sessions, onboarding, consents, the approval gate. `events`: church events and the guard for rides |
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

## Tests

`uv run pytest tests/unit` needs nothing else. `uv run pytest tests` also needs Docker: it
builds the database image and starts its own containers.
