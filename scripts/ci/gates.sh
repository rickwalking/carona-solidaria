#!/usr/bin/env bash
# Single source of truth for the quality gates. Runs identically locally
# (make gates-fast / make gates-full / pre-push) and in GitHub Actions.
#
#   scripts/ci/gates.sh fast [all|backend|mobile]
#   scripts/ci/gates.sh full [all|backend|mobile|contract|security]
#
# fast: backend ruff check, ruff format --check, mypy --strict, import-linter, unit tests;
#       mobile tsc --noEmit, eslint, prettier --check, jest.
# full: backend static checks + every test under backend/tests (unit, integration with
#       testcontainers, migration round trip) with coverage thresholds, pip-audit;
#       mobile static checks + jest with coverage, expo-doctor, npm audit;
#       contract drift; gitleaks.
#
# Staged activation: parts of the stack arrive in later stories (backend app and DB in
# CS-002, mobile app in CS-003). A gate whose subject does not exist yet reports NOT
# ACTIVE with the trigger that turns it on. Three rules keep that from becoming a way
# around a gate:
#   1. Subjects are detected broadly (by content, not one filename), and a half-present
#      subject fails (e.g. mobile files without package.json, a FastAPI app outside
#      app/main.py, Alembic config without the migration round-trip test).
#   2. scripts/ci/active-gates lists every gate already activated; a listed gate that
#      reports NOT ACTIVE fails.
#   3. Thresholds, test paths and coverage settings live here and in
#      scripts/ci/coverage.rc, not in the packages they police. They may only rise.
set -euo pipefail

BACKEND_COVERAGE_MIN=85
MOBILE_COVERAGE_MIN=70
# 100% line coverage (plan section 7) on the Membership approval gate and the Caronas
# location-privacy service. Each entry is "<key>:<context dir>:<required file>", paths
# relative to backend/. Once the context directory exists the file must exist and be
# fully covered (the gate cannot be dodged by naming the module differently).
#   membership/deps.py  exports get_approved_user (plan section 4b, per-context layout)
#   caronas/privacy.py  grid snapping and the reveal rule (plan section 4b, DDD-1)
BACKEND_FULL_COVERAGE=(
  "coverage:membership:app/modules/membership:app/modules/membership/deps.py"
  "coverage:caronas:app/modules/caronas:app/modules/caronas/privacy.py"
)
# The Alembic round trip (upgrade head -> check -> downgrade -1 -> upgrade head) runs as
# an integration test against our DB image via testcontainers, locally and in CI alike.
MIGRATION_TEST="tests/integration/test_migrations.py"
# pytest flags owned by the gates; `-o addopts=` drops project addopts so package config
# cannot deselect tests or disable plugins behind the gate's back.
PYTEST_FLAGS=(-o addopts= --strict-markers --strict-config -ra)

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND="${REPO_ROOT}/backend"
MOBILE="${REPO_ROOT}/mobile"
COVERAGE_RC="${REPO_ROOT}/scripts/ci/coverage.rc"
ACTIVE_GATES="${REPO_ROOT}/scripts/ci/active-gates"

RAN=()
INACTIVE=()

step() {
  # step <name> <command...>: run a gate step from the current directory.
  local name="$1"
  shift
  echo
  echo "==> ${name}"
  echo "    \$ $*"
  "$@"
  RAN+=("${name}")
}

fail() {
  echo "gates.sh: $*" >&2
  exit 1
}

is_activated() {
  grep -qxF -- "$1" <(sed -e 's/#.*//' -e 's/[[:space:]]*$//' "${ACTIVE_GATES}")
}

inactive() {
  # inactive <key> <name> <reason>: record a gate that has no subject yet, unless the
  # gate was already activated (listed in scripts/ci/active-gates), which fails.
  local key="$1" name="$2" reason="$3"
  if is_activated "${key}"; then
    fail "${name}: gate '${key}' is listed in scripts/ci/active-gates but its subject is gone (${reason})"
  fi
  echo
  echo "==> ${name}: NOT ACTIVE (${reason})"
  INACTIVE+=("${name}: ${reason}")
}

tracked_files() {
  # Files git would commit under a path (tracked or untracked, not ignored).
  git -C "${REPO_ROOT}" ls-files --cached --others --exclude-standard -- "$@"
}

# ---------------------------------------------------------------- backend

backend_sync() {
  [[ -f "${BACKEND}/pyproject.toml" ]] || fail "backend/pyproject.toml is missing"
  cd "${BACKEND}"
  step "backend: uv sync --locked" uv sync --locked
}

backend_static() {
  step "backend: ruff check" uv run --locked ruff check .
  step "backend: ruff format --check" uv run --locked ruff format --check .
  step "backend: mypy --strict" uv run --locked mypy --strict
  step "backend: import-linter" uv run --locked lint-imports
}

migrations_configured() {
  [[ -f "${BACKEND}/alembic.ini" || -d "${BACKEND}/alembic" ]] ||
    grep -q '^\[tool\.alembic\]' "${BACKEND}/pyproject.toml"
}

backend_fast() {
  backend_sync
  backend_static
  step "backend: unit tests" uv run --locked pytest "${PYTEST_FLAGS[@]}" tests/unit
}

backend_full() {
  backend_sync
  backend_static

  if migrations_configured; then
    [[ -f "${BACKEND}/${MIGRATION_TEST}" ]] ||
      fail "Alembic is configured but backend/${MIGRATION_TEST} (the migration round trip) is missing"
  else
    inactive migrations "backend: migration round trip" "no Alembic config in backend/ yet; CS-002 adds it"
  fi

  # Every test under backend/tests (unit + integration) in one run, with coverage.
  step "backend: all tests under coverage" uv run --locked coverage run --rcfile="${COVERAGE_RC}" \
    -m pytest "${PYTEST_FLAGS[@]}" tests
  step "backend: coverage >= ${BACKEND_COVERAGE_MIN}%" uv run --locked coverage report \
    --rcfile="${COVERAGE_RC}" --fail-under="${BACKEND_COVERAGE_MIN}"

  local entry key rest context file
  for entry in "${BACKEND_FULL_COVERAGE[@]}"; do
    key="${entry%:*:*}"
    rest="${entry#"${key}":}"
    context="${rest%%:*}"
    file="${rest#*:}"
    if [[ ! -d "${BACKEND}/${context}" ]]; then
      inactive "${key}" "backend: coverage 100% on ${file}" "no backend/${context} yet"
      continue
    fi
    [[ -f "${BACKEND}/${file}" ]] ||
      fail "backend/${context} exists but backend/${file} (100% coverage target) does not"
    step "backend: coverage 100% on ${file}" uv run --locked coverage report \
      --rcfile="${COVERAGE_RC}" --include="${file}" --fail-under=100
  done

  step "backend: pip-audit" backend_pip_audit
}

backend_pip_audit() {
  local reqs
  reqs="$(mktemp)"
  uv export --locked --all-groups --no-hashes --no-emit-project --format requirements-txt \
    --output-file "${reqs}" >/dev/null
  [[ -s "${reqs}" ]] || fail "uv export produced no requirements to audit"
  uv run --locked pip-audit --strict --no-deps --disable-pip -r "${reqs}"
  rm -f "${reqs}"
}

# ---------------------------------------------------------------- mobile

mobile_present() {
  if [[ -f "${MOBILE}/package.json" ]]; then
    return 0
  fi
  # Without package.json the directory may only hold docs. Anything else means a
  # half-scaffolded app that would otherwise escape the gates.
  local stray
  stray="$(tracked_files mobile | grep -v -E '(\.md|/\.gitkeep)$' | head -n 1 || true)"
  [[ -z "${stray}" ]] || fail "mobile/ has source files (${stray}) but no package.json"
  return 1
}

mobile_install() {
  cd "${MOBILE}"
  [[ -f package-lock.json ]] || fail "mobile/package-lock.json is missing (npm ci needs it)"
  step "mobile: npm ci" npm ci --no-audit --no-fund
}

mobile_static() {
  step "mobile: tsc --noEmit" npx --no-install tsc --noEmit
  step "mobile: eslint" npx --no-install eslint . --max-warnings=0
  step "mobile: prettier --check" npx --no-install prettier --check .
}

mobile_fast() {
  if ! mobile_present; then
    inactive mobile "mobile: tsc, eslint, prettier, jest" "no mobile/package.json yet; CS-003 activates them"
    return 0
  fi
  mobile_install
  mobile_static
  step "mobile: jest" npx --no-install jest --ci
}

mobile_full() {
  if ! mobile_present; then
    inactive mobile "mobile: tsc, eslint, prettier, jest + coverage, expo-doctor, npm audit" \
      "no mobile/package.json yet; CS-003 activates them"
    return 0
  fi
  mobile_install
  mobile_static
  step "mobile: jest + coverage >= ${MOBILE_COVERAGE_MIN}%" npx --no-install jest --ci --coverage \
    --coverageThreshold="{\"global\":{\"lines\":${MOBILE_COVERAGE_MIN}}}"
  step "mobile: expo-doctor" npx --no-install expo-doctor
  step "mobile: npm audit (high+)" npm audit --audit-level=high
}

# ---------------------------------------------------------------- contract

contract_full() {
  cd "${REPO_ROOT}"
  local apps
  apps="$(tracked_files backend/app | grep -E '\.py$' | (cd "${REPO_ROOT}" && xargs -r grep -l -E 'FastAPI\(' --) || true)"
  if [[ ! -f "${BACKEND}/app/main.py" ]]; then
    [[ -z "${apps}" ]] ||
      fail "a FastAPI app exists (${apps//$'\n'/ }) but backend/app/main.py (the contract source) does not"
    [[ ! -e "${REPO_ROOT}/contract/openapi.json" ]] ||
      fail "contract/openapi.json exists but backend/app/main.py (its generator) does not"
    inactive contract "contract: OpenAPI + client drift" "no backend app yet; CS-002 activates it"
    return 0
  fi
  step "contract: regenerate (make contract)" "${REPO_ROOT}/scripts/contract.sh"
  local -a paths=(contract)
  [[ -d "${MOBILE}/src/api/generated" ]] && paths+=(mobile/src/api/generated)
  step "contract: no drift in ${paths[*]}" git diff --exit-code -- "${paths[@]}"
  local untracked
  untracked="$(git ls-files --others --exclude-standard -- "${paths[@]}")"
  [[ -z "${untracked}" ]] || fail "contract drift: untracked generated files: ${untracked//$'\n'/ }"
}

# ---------------------------------------------------------------- security

security_full() {
  cd "${REPO_ROOT}"
  step "security: gitleaks canary (planted secrets are detected)" \
    "${REPO_ROOT}/scripts/ci/gitleaks.sh" canary
  step "security: gitleaks (full git history)" "${REPO_ROOT}/scripts/ci/gitleaks.sh" history
}

# ---------------------------------------------------------------- main

summary() {
  local item
  echo
  echo "================ gates.sh ${MODE} ${AREA}: PASSED ================"
  echo "ran ${#RAN[@]} step(s):"
  if [[ ${#RAN[@]} -gt 0 ]]; then
    for item in "${RAN[@]}"; do echo "  ok  ${item}"; done
  fi
  if [[ ${#INACTIVE[@]} -gt 0 ]]; then
    echo "not active yet (staged activation, turns on automatically):"
    for item in "${INACTIVE[@]}"; do echo "  --  ${item}"; done
  fi
}

MODE="${1:-}"
AREA="${2:-all}"

[[ -f "${ACTIVE_GATES}" ]] || fail "scripts/ci/active-gates is missing"

case "${MODE}:${AREA}" in
  fast:all) backend_fast; mobile_fast ;;
  fast:backend) backend_fast ;;
  fast:mobile) mobile_fast ;;
  full:all) backend_full; mobile_full; contract_full; security_full ;;
  full:backend) backend_full ;;
  full:mobile) mobile_full ;;
  full:contract) contract_full ;;
  full:security) security_full ;;
  *)
    echo "usage: $0 fast [all|backend|mobile]" >&2
    echo "       $0 full [all|backend|mobile|contract|security]" >&2
    exit 2
    ;;
esac

summary
