# 0007 — Testing strategy: real PostGIS, structural gate test, coverage ratchet

- Status: Accepted
- Date: 2026-12-21
- Deciders: the project lead, architect

## Context and problem statement

The riskiest parts of this system live in the database and in cross-cutting rules: PostGIS
queries, exclusion constraints, triggers, row locks, grants, pgmq, and an approval gate that
must cover every route. Tests against a fake or substitute database would pass while production
fails. We need a strategy that tests these against the real thing, turns cross-cutting rules
into structural tests, and keeps coverage from eroding.

## Decision drivers

- PostGIS, pgmq, exclusion constraints and `SECURITY DEFINER` triggers do not exist in SQLite.
- Integration tests must run on the same database image as production.
- "Every route is gated" must be checked by enumeration, not by remembering to add a test.
- Coverage must rise or hold, never drop (the project lead's choice at OPEN-13).
- A Linux-only developer and a small team: E2E automation must earn its cost.

## Considered options

- Integration tests on our own DB image (PG18 + PostGIS + pgmq) via testcontainers locally and
  a service container in CI, versus SQLite or mocked repositories for speed.
- Approval gate checked by a structural test over `app.routes`, versus one test per endpoint.
- E2E in v1 (Maestro) versus post-v1 with a manual smoke checklist for the pilot (OPEN-14).

## Decision outcome

Chosen options: real database image, structural tests, a coverage ratchet, E2E post-v1.

- **Backend unit:** pytest on services and policies with fake repositories (privacy fuzzing and
  reveal rule, token rotation, aggregate invariants). Tests first for services and policies.
- **Backend integration:** pytest + httpx `AsyncClient` against **our own DB image**.
  pytest-asyncio with a session-scoped loop and savepoint rollback per test. **No SQLite, ever.**
  Covers the approval gate, the seat-count race, nearby ordering and the reveal rule.
- **Migration:** `alembic upgrade head` → `alembic check` (no model drift) → `downgrade -1` →
  `upgrade head`, plus an upgrade test from a schema-only dump of production (no staging,
  ADR 0010).
- **Structural tests** (acceptance criteria, not suggestions):
  - Approval gate: enumerate `app.routes`; every route outside the allowlist must return 403
    for a pending user.
  - Grants: the app role gets `permission denied` writing `event_commitments` (ADR 0011).
  - Commitment consistency property test, booking/offer event divergence, cross-cohort writes
    as the app role, and a domain-event payload allowlist.
  - Concurrency: last-seat race, two-offer accept race, cancel/suspend/block-vs-accept.
  - Serializer test: no exact points from nearby or list endpoints.
- **Mobile:** jest-expo + React Native Testing Library for hooks, components and session
  logic; the mutator refresh flow with MSW; `tsc --noEmit` on the generated client.
- **Security:** gitleaks, pip-audit, bandit rules via ruff `S`, npm audit (high and above).
- **Coverage:** backend 85% (statement + branch, the stricter reading of the plan's
  "lines"); 100% on the Caronas privacy code (grid and reveal, in
  `app/modules/caronas/privacy.py`) and on the Membership approval gate
  (`get_approved_user`, in `app/modules/membership/deps.py`); mobile 70% lines (jest).
  Ratchet up-or-hold only. `gates.sh` holds the thresholds and fails if a context
  directory exists without its 100% target file. Coverage settings come from
  `scripts/ci/coverage.rc`; pytest runs with gate-owned collection flags, every committed
  test file must be collected, and `scripts/ci/check_tool_config.py` rejects package
  config or conftest hooks that would shrink the measured set or rewrite results.
- **Migration round trip in CI:** it runs as `tests/integration/test_migrations.py` against
  our DB image through testcontainers, the same way locally and in CI (GitHub runners have
  Docker). This replaces the separate CI service container the plan mentions in §7: one path
  for both environments, and the custom image needs no registry before CS-013.
- **E2E:** post-v1 Maestro on an Android emulator; the pilot uses
  `docs/qa/smoke-checklist.md`.
- **Suppressions:** no `# pragma: no cover`, `type: ignore`, `eslint-disable` or
  `@ts-expect-error` without a linked reason; the integrity scan flags them.

## Consequences

### Good

- What passes in CI passes on the production database engine and extensions.
- A new route without the gate, a new write grant or a new PII field in an event payload fails
  CI automatically.
- Coverage cannot silently drop.

### Bad

- Integration tests need Docker and are slower; they run in `full`, not `fast`.
- Our custom DB image must be built before integration tests can run in CI.
- No automated E2E in v1; regressions in full user flows rely on the manual checklist.

### Neutral

- The structural tests named in the plan are the mitigation for the residual risk that the
  design was not prototyped; CS-002 and CS-008 must land them before feature endpoints.

## Confirmation

- `gates.sh full` runs integration tests on the DB image, the migration round trip and the
  coverage thresholds (epic AC-2); `fast` runs unit tests.
- The structural route test fails CI on an ungated route (epic AC-3).
- QA reproduces the gates before a story is accepted. The threshold values live in
  `scripts/ci/gates.sh` and the coverage settings in `scripts/ci/coverage.rc`;
  `_bmad/harness.yaml` declares the ratchet policy (up-or-hold) and the integrity patterns.

## Links

- Plan [§7 Testing](../../_bmad-output/arch/CS-000.arch-plan.md#7-testing)
- Plan [§12 Acceptance criteria](../../_bmad-output/arch/CS-000.arch-plan.md#12-acceptance-criteria-epic-level--stories-inherit-and-refine)
- Plan [Residual risk](../../_bmad-output/arch/CS-000.arch-plan.md#residual-risk-accepted-at-skeptical-close)
- Related: [0001](0001-monorepo-layout-and-tooling.md), [0004](0004-auth-sso-jwt-approval-gate.md), [0005](0005-location-privacy-model.md), [0011](0011-db-derived-invariants-event-commitments.md)
- Stories: CS-001 (gates), CS-002 (DB image, structural gate test), CS-003, CS-008
