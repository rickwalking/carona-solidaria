# Architecture Decision Records

Decisions for Carona Solidária, in [MADR](https://adr.github.io/madr/) format. The source plan
is `_bmad-output/arch/CS-000.arch-plan.md`.

| #    | Title                                                                                                                            | Status   |
| ---- | -------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 0001 | [Monorepo layout and tooling](0001-monorepo-layout-and-tooling.md)                                                               | Accepted |
| 0002 | [Backend: FastAPI + SQLAlchemy async + PostGIS, domain-module layering](0002-backend-fastapi-sqlalchemy-postgis.md)              | Accepted |
| 0003 | [Mobile: React Native + Expo + EAS (no Mac), Expo Router](0003-mobile-react-native-expo.md)                                      | Accepted |
| 0004 | [Auth: Google + Apple SSO, JWT + rotating refresh, approval gate](0004-auth-sso-jwt-approval-gate.md)                            | Accepted |
| 0005 | [Location privacy model: fixed 500 m grid, asymmetric reveal, expiry](0005-location-privacy-model.md)                            | Accepted |
| 0006 | [API contract: OpenAPI as source of truth, orval codegen, drift gate](0006-api-contract-openapi-orval.md)                        | Accepted |
| 0007 | [Testing strategy: real PostGIS, structural gate test, coverage ratchet](0007-testing-strategy.md)                               | Accepted |
| 0008 | [Domain events and jobs: pgmq, worker, DLQ + sweeper; push via Expo](0008-domain-events-pgmq-worker.md)                          | Accepted |
| 0009 | [LGPD: consents, retention, deletion, export and transfers](0009-lgpd.md)                                                        | Accepted |
| 0010 | [Hosting: Hetzner CX43, Docker Compose, production only, backups](0010-hosting-hetzner-compose.md)                               | Accepted |
| 0011 | [DB-derived invariants: `event_commitments` maintained only by triggers](0011-db-derived-invariants-event-commitments.md)        | Accepted |
| 0012 | [Mobile client data and offline: allowlisted cache, `/config`-driven look, version gate](0012-mobile-client-data-and-offline.md) | Accepted |
| 0013 | [Admin console: one allowlist entry, default deny inside the mount](0013-admin-console-default-deny.md)                          | Accepted |

To add an ADR, copy [template.md](template.md) to `NNNN-short-title.md` using the next free
number, fill in every MADR section, and add a row to this table. Supersede an accepted ADR with
a new one rather than rewriting it.
