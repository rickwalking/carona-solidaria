# 0010 — Hosting: Hetzner CX43 (shared; reuses preview-caddy via a dedicated import), Docker Compose (prod only, no staging), backups and restore test, deploy over SSH from CI

- Status: Accepted
- Date: 2026-12-21
- Deciders: the project lead, architect

## Context and problem statement

The project is non-profit with no hosting budget. The project lead already has access to a
Hetzner Cloud CX43 (8 shared vCPU, 16 GB RAM, 160 GB disk) that runs two other Compose projects
behind a shared `preview-caddy` reverse proxy. We need production hosting for the database,
API and worker, a safe deploy path, and backups that respect account deletion.

## Decision drivers

- No new hosting cost; reuse the existing machine.
- Do not disturb the co-hosted apps.
- Postgres with PostGIS and pgmq in our own image (ADR 0008).
- Backups must be offsite, encrypted, tested, and must not resurrect purged personal data.
- Simple operations for a small team.

## Considered options

- The existing CX43 with Docker Compose (chosen at OPEN-10), versus a managed platform.
- Environments: production and staging as separate Compose projects (first draft), versus
  local and production only (the project lead's later decision).
- Reverse proxy: a dedicated Caddy import in the shared `preview-caddy` (option A, chosen),
  versus other ways of exposing the API on the shared host.

## Decision outcome

Chosen option: Compose project `carona` on the CX43, production only, with the final values
below. The decision log's first OPEN-10 entry (Postgres 17, production plus staging) is
**superseded**: PostgreSQL 18 per research R2, and no staging per the OPEN-10 environments
decision.

- **Services:** `db` (our PG18 + PostGIS + pgmq image), `api`, `worker`. Memory limits: db 2 GB,
  api 1 GB, worker 512 MB. The API binds to `127.0.0.1` only; Postgres is never published.
- **Proxy:** a dedicated Caddy import directory for Carona plus one `import` line in the main
  Caddyfile. This needs a one-time `preview-caddy` recreate at a quiet hour (seconds of downtime
  for co-hosted apps); after that, changes are `caddy reload` only.
- **Hostnames** are config-driven (`PUBLIC_BASE_URL`, `API_BASE_URL`, `ADMIN_BASE_URL`). An
  sslip.io hostname is used only for early smoke tests; the church domain is an external
  dependency before real members use a store build.
- **Host hygiene:** a dedicated deploy user limited to the Carona directory; secrets in an
  `.env` file with 0600 permissions; image prune keeping the last 3 tags; Docker logs 7 days.
- **Deploy:** CI builds images to GHCR, then GitHub Actions deploys over SSH. Before migrations
  every deploy streams an encrypted `pg_dump` offsite (no local file) and verifies size and
  SHA-256; **the migration aborts if the backup fails**. Migrations are expand → migrate →
  contract. Rollback redeploys the previous image; `alembic downgrade` only for reversible ones.
- **No staging:** mitigated by the CI migration round trip, an upgrade test from a production
  schema dump, the pre-migration dump, config flags for risky features, and an `is_test` cohort
  in production (EAS `preview` builds point at the production API).
- **Backups:** nightly encrypted dump to S3-compatible offsite storage, never local disk. Every
  set is kept **at most 30 days** (nightly 30 d, pre-deploy 14 d), so purged PII leaves all
  backups within 30 days of the purge.
- **Purge ledger:** each purge appends user ID and timestamp (no PII) to an append-only offsite
  object with a 60-day object lock, outside the DB.
- **Restore:** a restored DB boots with API and worker disabled (`MAINTENANCE=restore`),
  replays every ledger entry newer than the backup plus any deletion past day 30, then enables
  the app. A monthly automated restore test runs this and asserts no PII for ledger users.
- **Recovery objectives:** RPO 24 h, RTO 4 h for v1. WAL archiving / PITR is deferred.
- **Monitoring:** uptime checks, Sentry (EU region), `/health` and `/ready`, disk alert at 90%.

## Consequences

### Good

- Zero extra hosting cost; one machine, one Compose file.
- Backups cannot undo a deletion, and the restore path is exercised every month.

### Bad

- Shared host: noisy neighbours, a single point of failure, disk 85% used at inspection.
- No staging: production is the first shared environment; preview builds hit production.
- RPO 24 h means up to a day of data can be lost; accepted for v1.

### Neutral

- The offsite storage provider is not fixed (an S3-compatible bucket, for example Hetzner
  Object Storage); the project lead provisions it in CS-013.

## Confirmation

- CS-013 ACs: verified pre-migration backup gate, nightly backup, monthly restore test that
  fails loudly and records restore time against the 4 h RTO, disk alert at 90%.
- CI migration round trip and production-schema upgrade test (ADR 0007).
- The single-worker guard and `/ready` heartbeat check (ADR 0008).

## Links

- Plan [§10 Rollout and rollback](../../_bmad-output/arch/CS-000.arch-plan.md#10-rollout-and-rollback)
- Plan [§10b External dependencies](../../_bmad-output/arch/CS-000.arch-plan.md#10b-external-dependencies-outside-the-code)
- Plan [Decision log](../../_bmad-output/arch/CS-000.arch-plan.md#decision-log) (OPEN-10, environments, shared host, domain, R2, skeptical r3, r5)
- Plan [Residual risk](../../_bmad-output/arch/CS-000.arch-plan.md#residual-risk-accepted-at-skeptical-close)
- Related: [0008](0008-domain-events-pgmq-worker.md), [0009](0009-lgpd.md)
- Stories: CS-002 (DB image), CS-013 (deploy, backups, restore)
