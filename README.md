# Carona Solidária

A non-profit ride-sharing app for church members: members sign in with Google or Apple,
are approved by coordinators, and offer or find rides ("caronas") to church events.

| Path                  | What                                                       |
| --------------------- | ---------------------------------------------------------- |
| `backend/`            | FastAPI API and worker (Python 3.14, uv)                   |
| `mobile/`             | React Native + Expo app (scaffolded in CS-003)             |
| `contract/`           | Committed OpenAPI contract, generated from the backend     |
| `scripts/ci/gates.sh` | The quality gates, shared by local runs and GitHub Actions |
| `docs/decisions/`     | Architecture decision records (MADR)                       |
| `docs/stories/`       | BMAD stories; status in `prd-docs/sprint-status.yaml`      |
| `_bmad-output/arch/`  | Architecture plan and reviews                              |
| `_bmad/harness.yaml`  | Harness contract: tiers, high-risk areas, gates            |

## Getting started

Requirements: Python 3.14 and [uv](https://docs.astral.sh/uv/), Node 22 + npm, Docker,
make, curl.

```sh
cp .env.example .env   # fill in local values; never commit .env
make hooks             # pre-commit: ruff, prettier, gitleaks; pre-push: fast gates
make gates-fast        # lint, format, types, import boundaries, unit tests
make gates-full        # + integration, migrations, coverage, contract drift, audits
```

Rules for contributors and coding agents: [`CLAUDE.md`](CLAUDE.md).
