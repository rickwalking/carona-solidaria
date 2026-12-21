# 0002 — Backend: FastAPI + SQLAlchemy async + PostGIS, domain-module layering

- Status: Accepted
- Date: 2026-12-21
- Deciders: the project lead, architect

## Context and problem statement

The backend serves the mobile app and a coordinator admin. Its core is geographic
(nearby offers and requests around church events) and its invariants are concurrency-sensitive
(seats, one commitment per leg). We need a stack and an internal structure that keep domain
rules testable and boundaries visible, without the ceremony a small team cannot sustain.

## Decision drivers

- Spatial queries on real geography types (nearby search, distance, grid snapping).
- Async I/O for a single small API process.
- Clear bounded contexts so privacy- and auth-sensitive code is easy to locate and review.
- DDD for language and boundaries, not for ceremony (the project lead's constraint at OPEN-5).
- Single tenant now, open to more churches later (OPEN-4).

## Considered options

- Stack: Python 3.14, FastAPI, Pydantic v2, SQLAlchemy 2.1 async (asyncpg), GeoAlchemy2,
  Alembic, SQLAdmin on PostgreSQL 18 + PostGIS (research R2-A), versus Python 3.13 +
  PostgreSQL 17 + SQLAlchemy 2.0 + the `uuid6` package (R2-B).
- Layout: domain modules per bounded context (OPEN-5 option A), versus a technical-layer
  layout (all routers together, all models together).
- Persistence model (DDD-2): SQLAlchemy models are the aggregates, versus separate pure-domain
  classes with a mapper layer.

## Decision outcome

Chosen options: the R2-A stack, domain modules, and ORM models as aggregates.

- **Why R2-A:** native UUIDv7 (`uuid.uuid7()` in Python 3.14, `uuidv7()` in PG18) with no extra
  dependency, and current versions. Library wheels and the PG18 PostGIS image tag are verified
  at scaffold, with a per-library fallback.
- **Four bounded contexts** under `backend/app/modules/`: Membership (supporting), Events
  (supporting), Caronas (core: offers, requests, bookings, nearby search, location privacy) and
  Notifications (generic, reacts to domain events). A tiny `shared` kernel holds `GeoPoint`,
  `GridCell`, `Distance`, IDs, clock and the `DomainEvent` base.
- **Layering inside a context:** router → service → repository. Routers hold no business logic.
  Repositories are the only place with queries and PostGIS functions. Services load, call
  behavior, save and publish. `schemas.py` holds Pydantic DTOs; ORM objects are never exposed.
- **DDD-lite:** SQLAlchemy models are the aggregates, with behavior methods that enforce
  invariants (for example `RideOffer.accept`). Value objects are frozen dataclasses: non-spatial
  ones map as SQLAlchemy composites; `GeoPoint` maps through `TypeDecorator(impl=Geography)` so
  spatial functions keep working (research A7). No mapper layer, no CQRS, no event sourcing, no
  generic repository.
- **Boundaries (import-linter):** `models.py` must not import `sqlalchemy.ext.asyncio`,
  `repository` or `service`; a context may import only another context's `service` and `deps`;
  `shared` imports nothing from `modules`.
- **Cross-cutting:** problem+json errors (RFC 9457), cursor pagination, `Idempotency-Key` on
  mutations, and synchronous guards (`require_open`, membership and block checks) that take row
  locks in a fixed order through one `acquire_ride_guards()` helper.

## Consequences

### Good

- Privacy, auth and invariant code each have one obvious home, which matches the
  `high_risk_areas` in the harness.
- Services unit-test with fake repositories; aggregates have no session access.
- A future tenant filter lands in one layer (repositories), and UUIDv7 keys merge cleanly.

### Bad

- ORM-as-aggregate couples domain objects to SQLAlchemy; a model change is both a domain
  and a schema change.
- Python 3.14 and SQLAlchemy 2.1 are recent; some libraries may lag (validation W7).
- One deliberate exception to one-aggregate-per-transaction: accepting an invite updates
  `RideOffer` and `RideRequest` together.

### Neutral

- Schema changes go only through Alembic, with reviewed autogenerate output and working
  downgrades.
- SQLAdmin cannot render geography columns in forms; they are excluded or given a custom
  converter (research A8).

## Confirmation

- import-linter contracts run in `gates.sh fast`; a context importing another's `models` or
  `repository`, or `models.py` importing the async session, fails CI (epic AC-4).
- mypy --strict and ruff run in `fast`.
- `alembic upgrade head → alembic check → downgrade -1 → upgrade head` runs in `full`.
- Concurrency tests for the guard lock order (cancel-, suspend- and block-vs-accept) land in
  CS-002/CS-008 before feature endpoints build on them.

## Links

- Plan [§2 Stack](../../_bmad-output/arch/CS-000.arch-plan.md#2-stack-decided-before-this-plan)
- Plan [§4 Modules](../../_bmad-output/arch/CS-000.arch-plan.md#4-modules-and-responsibilities)
- Plan [§4b Domain model](../../_bmad-output/arch/CS-000.arch-plan.md#4b-domain-model-ddd-lite--decided)
- Plan [Decision log](../../_bmad-output/arch/CS-000.arch-plan.md#decision-log) (OPEN-4, OPEN-5, DDD-1..7, R2)
- Related: [0007](0007-testing-strategy.md), [0008](0008-domain-events-pgmq-worker.md), [0011](0011-db-derived-invariants-event-commitments.md)
- Stories: CS-002 (backend skeleton), CS-007, CS-008
