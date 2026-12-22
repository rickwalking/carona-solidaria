# 0001 — Monorepo layout and tooling (uv, ruff, mypy --strict, npm, Makefile, gates.sh)

- Status: Accepted
- Date: 2026-12-21
- Deciders: the project lead, architect

## Context and problem statement

Carona Solidária has a Python backend, a React Native mobile app, a generated API contract
that ties them together, and a small team that relies heavily on coding agents. We need one
repository layout and one toolchain so that every story lands on the same enforced standards,
and so that what passes locally is exactly what passes in CI.

## Decision drivers

- One source of truth for quality gates, identical locally and in CI.
- The backend and mobile client must change together when the API changes (see ADR 0006).
- Fast feedback before push; the slower checks run in CI.
- Thresholds may only rise over time, never be quietly loosened.
- A small team: few tools, one entry point.

## Considered options

- A single monorepo (`backend/`, `mobile/`, `contract/`, `docs/`, `scripts/`) with a root
  `Makefile` and `scripts/ci/gates.sh`.
- Separate repositories for backend and mobile, with the contract published between them.
- Per-workflow gate definitions written directly in the GitHub Actions YAML.

Tooling choices settled during the grill (OPEN-8, OPEN-9):

- Mobile package manager: npm (chosen) over the alternatives.
- Python type checker: mypy --strict (chosen) over the alternatives.

## Decision outcome

Chosen option: a single monorepo with the layout in plan §3, because the contract drift gate
and the shared harness only work when both sides live in one tree.

- **Python (backend):** uv for dependencies and environments, ruff for lint and format,
  mypy --strict (SQLAlchemy typing and the Pydantic plugin), pytest, import-linter.
- **Mobile:** npm; TypeScript strict with `noUncheckedIndexedAccess`; ESLint
  (eslint-config-expo plus the TanStack Query plugin); Prettier; jest-expo.
- **Entry point:** the root `Makefile` (`make dev`, `make gates-fast`, `make gates-full`,
  `make contract`).
- **Gates:** `scripts/ci/gates.sh fast|full` is the single gate source. The Makefile, the
  pre-push hook and the GitHub Actions workflows (`backend.yml`, `mobile.yml`, `contract.yml`,
  path-filtered, plus `secrets.yml`, which runs gitleaks on every push and pull request with no
  path filter) call it; none defines its own checks.
  - `fast` (pre-push, about 1 min): backend `ruff check`, `ruff format --check`, mypy --strict,
    import-linter, unit tests; mobile `tsc --noEmit`, `eslint`, `prettier --check`, jest.
  - `full` (CI): `fast` plus integration tests on PostGIS, the migration round trip, contract
    drift, coverage thresholds, `expo-doctor`, gitleaks, pip-audit, npm audit.
- **Staged activation:** a gate whose subject does not exist yet reports `NOT ACTIVE` with the
  trigger that turns it on; it is never configured off. The mobile gates activate when
  `mobile/package.json` exists (CS-003); integration tests, the Alembic round trip and the
  contract drift check activate with the backend app (CS-002). Once the trigger exists the gate
  is mandatory, and a half-present stack (for example mobile sources without `package.json`)
  fails `gates.sh`. The activating story records the gate in `scripts/ci/active-gates`; a
  listed gate that later reports `NOT ACTIVE` fails, so a gate cannot be switched back off by
  renaming its trigger. This was the project lead's decision for sequencing: the backend is built
  first and the mobile app after the design work.
- **pre-commit:** ruff, prettier and gitleaks on staged files.
- **Ratchet:** quality thresholds (coverage, lint strictness) are up-or-hold only.
- **Agent rules:** a root `CLAUDE.md` plus `backend/CLAUDE.md` and `mobile/CLAUDE.md` carry
  the 13 rules from plan §8; `_bmad/harness.yaml` holds tiers, `high_risk_areas` and gates.

## Consequences

### Good

- One command reproduces CI locally; "green locally, red in CI" is limited to environment
  differences, not different checks.
- API changes, client regeneration and mobile usage land in one PR.
- Secrets are caught twice: at commit (pre-commit gitleaks) and in CI.

### Bad

- Two ecosystems (uv and npm) in one tree; contributors need both toolchains.
- CI must path-filter workflows to avoid running mobile jobs on backend-only changes.
- mypy --strict adds friction with libraries that have weak typing.

### Neutral

- Staged activation means the mobile half of `fast` reports `NOT ACTIVE` until CS-003 lands.
- Commits follow conventional commits, one branch per story (`cs-###-slug`), one PR per story.

## Confirmation

- `make gates-fast` on a clean clone exits 0, and GitHub Actions calls the same
  `scripts/ci/gates.sh` (epic AC-1).
- A commit containing a secret pattern fails in pre-commit and in CI (CS-001 AC).
- `_bmad/harness.yaml` records the gates and `high_risk_areas` (epic AC-6); QA reproduces the
  gates from `gates.sh` before a story is accepted.
- Review: a change to `gates.sh` that removes a check or lowers a threshold breaks the ratchet
  (CLAUDE.md rule 8) and is rejected.

## Links

- Plan [§3 Repository layout](../../_bmad-output/arch/CS-000.arch-plan.md#3-repository-layout-monorepo)
- Plan [§8 Harness and CLAUDE.md](../../_bmad-output/arch/CS-000.arch-plan.md#8-harness-and-claudemd)
- Plan [Decision log](../../_bmad-output/arch/CS-000.arch-plan.md#decision-log) (OPEN-8, OPEN-9)
- Related: [0002](0002-backend-fastapi-sqlalchemy-postgis.md), [0006](0006-api-contract-openapi-orval.md), [0007](0007-testing-strategy.md)
- Stories: CS-001 (harness), CS-002 (backend gates), CS-003 (mobile gates)
