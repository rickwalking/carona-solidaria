# Carona Solidária — agent and contributor rules

Non-profit ride-sharing app for church members: members sign in with Google or Apple,
are approved by coordinators, and offer or find rides ("caronas") to church events.
Monorepo: `backend/` (FastAPI, Python 3.14) and `mobile/` (React Native + Expo).

Source of truth for architecture: `_bmad-output/arch/CS-000.arch-plan.md`. Decisions:
`docs/decisions/` (ADRs 0001–0013). Stories: `docs/stories/`, status in
`prd-docs/sprint-status.yaml`. Harness contract: `_bmad/harness.yaml`.
Stack-specific rules live in `backend/CLAUDE.md` and `mobile/CLAUDE.md`; they add to these
rules and never relax them.

## Commands

| Command           | What it does                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `make gates-fast` | Fast gates (`scripts/ci/gates.sh fast`): ruff, ruff format, mypy --strict, import-linter, unit tests; tsc, eslint, prettier, jest   |
| `make gates-full` | Fast + integration on PostGIS, Alembic round trip, coverage thresholds, contract drift, gitleaks, pip-audit, expo-doctor, npm audit |
| `make contract`   | Regenerate `contract/openapi.json` and `mobile/src/api/generated/**`                                                                |
| `make dev`        | docker compose: db, api, worker                                                                                                     |
| `make hooks`      | Install pre-commit (ruff, prettier, gitleaks) and pre-push (`gates.sh fast`) hooks                                                  |

`scripts/ci/gates.sh` is the only place gates are defined. GitHub Actions
(`.github/workflows/{backend,mobile,contract,secrets}.yml`) calls the same script. A gate
that reports NOT ACTIVE has no subject yet (staged activation, for example mobile gates
before `mobile/package.json` exists); it turns on by itself when the subject lands. The
story that activates a gate must add its key to `scripts/ci/active-gates` in the same PR
(an active gate missing from the list fails); from then on the gate failing to find its
subject is an error, not NOT ACTIVE. Thresholds, test
paths and coverage settings live in `scripts/ci/` (not in package config) and only rise.

## The 13 rules

1. **Language.** Code, identifiers, commits and docs are in English. User-facing strings
   are pt-BR, and only through i18n keys (never literals in UI code or API messages; the
   backend returns codes).
2. **Approval gate.** Every new member endpoint depends on `get_approved_user`. Never
   weaken the structural route test's allowlist without an ADR.
3. **Location privacy.** Never serialize `origin_point` / `pickup_point` outside the
   accepted-booking reveal path. Never log coordinates.
4. **Layering.** router → service → repository. SQL and PostGIS live only in
   repositories. Modules talk to each other only through service interfaces.
5. **Contract.** After any API change, run `make contract` and commit `openapi.json` plus
   the generated client. Never hand-edit `mobile/src/api/generated/**`.
6. **Database.** Schema changes only through Alembic. Review autogenerate output and keep
   downgrades working. Tests run on real PostGIS (never SQLite).
7. **Tests first** for services and policies. No `# pragma: no cover`, `type: ignore`,
   `noqa`, `eslint-disable` or `@ts-expect-error` without a linked reason (issue, ADR or
   story id) on the same line; the integrity scan flags every new one.
8. **Gates.** `make gates` must be green before commit or PR. Quality thresholds can only
   rise (ratchet). Never skip, weaken or delete a gate to get green; fix the code.
9. **Dependencies.** Ask before adding a new runtime dependency, on either side.
10. **Secrets.** None in the repo. Document variables in `.env.example` only. EAS secrets
    go in EAS, CI secrets in GitHub. gitleaks runs in pre-commit and CI.
11. **Git.** Conventional commits, a branch per story (`cs-###-slug`), a PR per story.
12. **Church identity.** Never hard-code the church name, branding or venue. Read them
    from config, so the app stays open to more churches.
13. **No domain logic in the database** except ADR-0011 (the `event_commitments`
    triggers). Never write to `event_commitments` from Python.

## High-risk areas (extra review, see `_bmad/harness.yaml`)

- `backend/app/modules/membership/**`, `backend/app/core/security.py`: auth, approval gate,
  LGPD deletion and export.
- `backend/app/modules/caronas/**` privacy service and reveal endpoint, and any serializer
  of `*_point` columns: location PII.
- `backend/alembic/versions/**`: migrations.
- `backend/app/admin/**`: privileged surface.
- `mobile/src/lib/session/**`, `mobile/src/api/client.ts`: token handling.
- `scripts/ci/**`, `.github/workflows/**`, `_bmad/harness.yaml`: the gates themselves.
