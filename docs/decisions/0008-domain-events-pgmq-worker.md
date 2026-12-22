# 0008 — Domain events and jobs: pgmq transactional queue, worker, DLQ + sweeper; push via Expo

- Status: Accepted
- Date: 2026-12-21
- Deciders: the project lead, architect

## Context and problem statement

Contexts react to each other: an accepted booking notifies the other party, a cancelled event
cleans up its rides, a deleted member's rides are cancelled. There is also scheduled work
(pending-booking expiry, reminders, retention purges, push receipts). A change that rolls back
must emit nothing, a failing handler must not be lost, and push notifications go to an external
service that cannot be made exactly-once. We want this without adding infrastructure to a small
shared host.

## Decision drivers

- Transactional enqueue: emit an event if and only if the state change commits.
- No extra infrastructure (no Redis, no broker, no pg_cron).
- Failures are retried with backoff and end in a dead-letter queue the coordinators can act on.
- At-least-once delivery with idempotent handlers.
- Push must be honest about ambiguity and never be the only channel for important information.
- Payloads in queues and dead letters must not become a second copy of personal data.

## Considered options

- pgmq in our own Postgres image, with `pgmq.send` inside the business transaction.
- procrastinate (dropped at research: no asyncpg connector).
- A plain outbox table polled by the worker (kept as the fallback if pgmq is unusable).
- Redis- or broker-based queues (rejected: extra infrastructure).

## Decision outcome

Chosen option: pgmq 1.13.x, built from source in our DB image, with one worker.

- **Queues:** `domain_events`, `jobs`, and dead letters `domain_events_dlq`, `jobs_dlq`.
- **Enqueue:** a service collects `aggregate.pull_events()` and calls `pgmq.send` in the same
  transaction before commit. An event exists only if some context reacts to it (DDD-4 catalog).
- **Payloads are IDs and enums only:** never names, phones, free text or coordinates. Handlers
  load current state, so a purged member yields a no-op.
- **Worker** (`python -m app.worker`, same image): reads with `vt=60s, qty=1`, dispatches
  sequentially, deletes on success. (Changed from `qty=10` in CS-005: a read counts as a delivery,
  so with a batch one message that kills the process would also push the untried messages behind
  it past the DLQ limit, and their visibility timeout would run while they wait.)
  On failure it sets the visibility timeout with backoff
  (30 s, 2 min, 10 min, 30 min). Long handlers heartbeat the timeout (+60 s past 30 s); a 5 min
  hard timeout counts as a failure.
- **Single worker:** Compose `replicas: 1` plus a startup `pg_try_advisory_lock`; a second
  instance exits.
- **Dead-lettering:** a message read with `read_ct > 5` moves to its DLQ (send + delete in one
  transaction) with the last error, handler name and timestamps. A **DLQ sweeper** every 5 min
  catches the cases the inline path missed. Age never dead-letters; messages older than 15 min
  only alert. SQLAdmin offers Replay and Discard; a non-empty DLQ alerts; DLQ archive kept 90 days.
- **Idempotency:** every handler is idempotent, keyed on `event_id`.
- **Synchronous guards stay synchronous:** Caronas checks event status, member status and blocks
  in the request transaction; async handlers only clean up and notify (target p95 1 min).
- **Push via Expo** with a delivery state machine in
  `notification_deliveries`: `sending` → `sent` → `delivered` / `delivered_unconfirmed` /
  `failed` / `abandoned`. Ambiguous `sending` rows older than 2 min are resolved by a
  table-driven `stale_sending` job: transactional pushes are resent (collapse key = dedupe key),
  discovery and announcements are abandoned. Receipts are checked every 15 min; no receipt
  after 24 h becomes `delivered_unconfirmed`. (Changed in CS-009: our own client on `httpx`
  instead of `exponent-server-sdk`, whose blocking calls would stop the worker's event loop.)
- **Push content:** generic text plus opaque IDs; no names, addresses, coordinates or phones.
  Push bodies are built at send time and not stored. Every transactional event is also in the
  in-app inbox (`notifications_inbox`), so a lost push loses no information.
- **Rate limits (EC-N1):** transactional never limited; discovery at most 1 per recipient per
  event per 6 h with a digest; announcements once per event; quiet hours 22:00–07:00.

## Consequences

### Good

- Exactly the transactional semantics we need with no extra service to run or back up.
- Failures are visible and recoverable by coordinators without database access.

### Bad

- Several moving parts for a small team: worker, sweeper, receipts, stale-sending and retention
  jobs. Accepted as residual risk; revisit after the pilot.
- One sequential worker caps throughput; scaling out needs a new decision.
- Queue tables need autovacuum tuning and dead-tuple monitoring.

### Neutral

- Transactional pushes may arrive twice; discovery pushes may be lost. Both are by design.

## Confirmation

- Gherkin "Event delivery" scenarios: rolled-back change emits nothing; poison message lands in
  the DLQ after more than 5 reads.
- Tests: handler past `vt` kept alive by the heartbeat, second worker refused, existing
  `sending` row; push crash-point tests; delayed, missing and outage receipt tests.
- A schema test enforces the allowed field types per event payload.
- `/ready` fails if the worker heartbeat is older than 2 min; queue depth, DLQ size and queue age
  are monitored.

## Links

- Plan [§4b Domain model](../../_bmad-output/arch/CS-000.arch-plan.md#4b-domain-model-ddd-lite--decided) (DDD-4, DDD-6)
- Plan [§4c Edge cases](../../_bmad-output/arch/CS-000.arch-plan.md#4c-edge-cases-sweep-2026-12-21) (EC-N1..N4)
- Plan [Decision log](../../_bmad-output/arch/CS-000.arch-plan.md#decision-log) (OPEN-7, skeptical r2, r4, r5, r6)
- Research: `_bmad-output/arch/CS-000.research.md` (pgmq confirmation), `CS-000.options.md`
- Related: [0002](0002-backend-fastapi-sqlalchemy-postgis.md), [0009](0009-lgpd.md), [0010](0010-hosting-hetzner-compose.md)
- Stories: CS-005 (event delivery, T3), CS-006 (DLQ admin), CS-009 (notifications)
