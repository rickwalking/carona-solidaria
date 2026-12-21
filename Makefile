# Single entry point for local work and CI. Every gate target delegates to
# scripts/ci/gates.sh so local runs and GitHub Actions stay identical.
SHELL := /usr/bin/env bash
.DEFAULT_GOAL := help

.PHONY: help dev test gates gates-fast gates-full contract hooks

help: ## List the targets
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-12s %s\n", $$1, $$2}'

dev: ## Start db, api and worker with docker compose (compose file lands in CS-002)
	@test -f docker-compose.yml || { echo "make dev: docker-compose.yml does not exist yet (CS-002 adds it)" >&2; exit 1; }
	docker compose up --build

test: ## Unit tests only (backend; mobile once mobile/package.json exists). Not a gate.
	cd backend && uv run --locked pytest tests/unit
	@if [ -f mobile/package.json ]; then cd mobile && npx --no-install jest; fi

gates: gates-fast ## Alias of gates-fast (run before every commit or PR)

gates-fast: ## Fast gates: lint, format, types, import boundaries, unit tests (backend + mobile)
	scripts/ci/gates.sh fast all

gates-full: ## Full gates: fast + integration, migrations, coverage, contract drift, audits, gitleaks
	scripts/ci/gates.sh full all

contract: ## Regenerate contract/openapi.json and the mobile API client
	scripts/contract.sh

hooks: ## Install the pre-commit and pre-push hooks
	uvx pre-commit@4.7.0 install --install-hooks
