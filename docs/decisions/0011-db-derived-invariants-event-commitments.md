# 0011 — DB-derived invariants: `event_commitments` maintained only by `SECURITY DEFINER` triggers on offers/bookings; app role has no write grant; this is the single allowed business rule in the DB

- Status: Accepted
- Date: 2026-12-21
- Deciders: the project lead, architect

## Context and problem statement

A member may hold at most one commitment per event leg: either driving (an offer `open` or
`full`) or riding (an `accepted` booking). Legs are `to_event` `[0,1)`, `from_event` `[1,2)`
and `round_trip` `[0,2)`, so driving there and riding back is allowed. This rule spans two
aggregates and many paths (API, admin, worker cleanup). The skeptical review showed that
per-path advisory locks could be bypassed (round 2) and that an app-maintained table could
drift from its sources (round 3). The rest of the codebase keeps domain logic out of the
database. We need one enforceable exception.

## Decision drivers

- No code path, present or future, may violate the invariant.
- Concurrent accepts must fail cleanly (409), not corrupt state.
- The commitment rows must always match their source rows, by construction.
- Business logic in the database stays an exception that is scoped and documented.

## Considered options

- Per member-event advisory locks with a fixed lock order (skeptical round 1; rejected in
  round 2: every path must remember to take the locks).
- An app-written `event_commitments` table with an exclusion constraint (round 2; rejected in
  round 3: the constraint does not guarantee the rows match offers and bookings).
- `event_commitments` derived only by triggers on the source tables, with no app write grant
  (round 3, chosen).

## Decision outcome

Chosen option: trigger-derived `event_commitments`, the single allowed business rule in the DB.

- **Table:** `event_commitments` with columns `id`, `event_id`, `member_id`,
  `legs int4range`, `kind` (driving, riding), `offer_id` (UNIQUE, NULL) and `booking_id`
  (UNIQUE, NULL); `CHECK (num_nonnulls(offer_id, booking_id) = 1)`;
  `EXCLUDE USING gist (event_id WITH =, member_id WITH =, legs WITH &&)` (needs `btree_gist`).
- **Triggers:** `AFTER INSERT OR UPDATE OR DELETE` row triggers on `ride_offers` and `bookings`
  (since migration 0009 `UPDATE OF` the columns that the commitment depends on: other updates,
  such as the expiry of exact points, must not repair a drift that the nightly job has to report)
  compute member, event and legs from the source row (offer → `driver_id` + direction; booking →
  `passenger_id` + `bookings.legs`). A row exists while the source is committing and is deleted
  otherwise; there is no `active` flag. An exclusion violation aborts the status change itself.
- **Hardening:** trigger functions are `SECURITY DEFINER`, owned by the migration role, with
  `SET search_path = pg_catalog, public, pg_temp` (named last, or it would be searched first) and
  schema-qualified references.
- **Grants:** the app DB role has no INSERT, UPDATE or DELETE on `event_commitments`, and no
  DELETE on `ride_offers` or `bookings` (history is anonymized, never hard-deleted).
- **Booking legs:** `bookings.legs` is set at creation from the booking-leg table (passenger's
  chosen direction, offer ∩ request, or a driver-narrowed invite); a CHECK trigger requires it
  to be non-empty and contained in the offer's legs.
- **Service mapping:** exclusion violations become 409 `already-booked` or `role-conflict`; a
  rare deadlock between conflicting inserts is retried once.
- **Scope:** CLAUDE.md rule 13 forbids any other domain logic in the DB and any write to
  `event_commitments` from Python. Seat capacity stays a service rule on the `RideOffer` row
  lock. Constraints (FKs, CHECKs, other exclusion constraints) remain ordinary data integrity.

## Consequences

### Good

- Admin, worker and future paths inherit the rule; the database rejects violations either way.
- Correspondence between commitments and sources holds by construction, not by convention.

### Bad

- Logic in PL/pgSQL is harder to read, test and debug than Python, and lives in migrations.
- `SECURITY DEFINER` functions are a privilege boundary that must be reviewed with care.
- Not prototyped yet: the triggers, grants and exclusion constraints are specified but unproven
  (residual risk).

### Neutral

- Pending bookings, open requests and invites create no commitment; several can coexist.
- Soft rules (hiding "request a ride" on a leg you drive, withdrawing other pending bookings on
  accept) stay in services.

## Confirmation

- Grant test in CI: the app role gets `permission denied` on direct writes to
  `event_commitments`.
- Trigger tests cover every allowed operation (insert, update, delete paths).
- Consistency property test, plus a nightly job that reports drift as a Sentry error and never
  auto-repairs.
- Concurrency tests: two-offer accept race, offer-vs-accept race, crossed accepts.
- CS-002 (roles and grants) and CS-008 must land these before feature endpoints build on them.
- Migrations (`backend/alembic/versions/**`) are a `high_risk_areas` entry.

## Links

- Plan [§4b Domain model](../../_bmad-output/arch/CS-000.arch-plan.md#4b-domain-model-ddd-lite--decided) (member-and-event invariants, booking-leg table)
- Plan [§5 Data model](../../_bmad-output/arch/CS-000.arch-plan.md#5-data-model-v1-draft)
- Plan [§8 Harness and CLAUDE.md](../../_bmad-output/arch/CS-000.arch-plan.md#8-harness-and-claudemd) (rule 13)
- Plan [Decision log](../../_bmad-output/arch/CS-000.arch-plan.md#decision-log) (skeptical r1, r2, r3, r4 INFO, r6)
- Related: [0002](0002-backend-fastapi-sqlalchemy-postgis.md), [0007](0007-testing-strategy.md)
- Stories: CS-002 (DB roles and grants), CS-008 (Caronas core, T3)
