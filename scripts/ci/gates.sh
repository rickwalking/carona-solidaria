#!/usr/bin/env bash
# Single source of truth for the quality gates. Runs identically locally
# (make gates-fast / make gates-full / pre-push) and in GitHub Actions.
#
#   scripts/ci/gates.sh fast [all|backend|mobile]
#   scripts/ci/gates.sh full [all|backend|mobile|contract|security]
#
# fast: backend ruff check, ruff format --check, mypy --strict, import-linter, unit tests;
#       mobile tsc --noEmit, eslint, prettier --check, jest.
# full: fast + integration tests, Alembic round trip, coverage thresholds, pip-audit,
#       expo-doctor, npm audit, contract drift, gitleaks.
#
# Staged activation: parts of the stack arrive in later stories (backend app and DB
# in CS-002, mobile app in CS-003). A gate whose subject does not exist yet reports
# NOT ACTIVE with the trigger that turns it on; it is never skipped once the trigger
# exists. Half-present stacks (e.g. mobile sources without mobile/package.json) fail.
#
# Thresholds live here, not in tool config, so they cannot be loosened from the
# packages they police. They may only rise (ratchet, plan section 7).
set -euo pipefail

BACKEND_COVERAGE_MIN=85
MOBILE_COVERAGE_MIN=70
# Modules that need 100% line coverage once they exist (plan section 7): the Caronas
# location-privacy service and the Membership approval gate. Paths are relative to backend/.
BACKEND_FULL_COVERAGE_GLOBS=(
  "app/modules/caronas/privacy*"
  "app/modules/membership/approval*"
)

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND="${REPO_ROOT}/backend"
MOBILE="${REPO_ROOT}/mobile"

declare -a RAN=()
declare -a INACTIVE=()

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

inactive() {
  # inactive <name> <reason>: record a gate that has no subject yet.
  echo
  echo "==> ${1}: NOT ACTIVE (${2})"
  INACTIVE+=("${1}: ${2}")
}

fail() {
  echo "gates.sh: $*" >&2
  exit 1
}

# ---------------------------------------------------------------- backend

backend_present() { [[ -f "${BACKEND}/pyproject.toml" ]]; }

has_python_tests() { [[ -d "$1" ]] && [[ -n "$(find "$1" -name 'test_*.py' -print -quit)" ]]; }

backend_sync() {
  cd "${BACKEND}"
  step "backend: uv sync --locked" uv sync --locked
}

backend_static() {
  step "backend: ruff check" uv run --locked ruff check .
  step "backend: ruff format --check" uv run --locked ruff format --check .
  step "backend: mypy --strict" uv run --locked mypy --strict
  step "backend: import-linter" uv run --locked lint-imports
}

backend_fast() {
  backend_present || fail "backend/pyproject.toml is missing"
  backend_sync
  backend_static
  step "backend: unit tests" uv run --locked pytest tests/unit
}

backend_full() {
  backend_present || fail "backend/pyproject.toml is missing"
  backend_sync
  backend_static

  # One pytest run collects unit + integration with coverage, so unit tests are not
  # run twice. Integration tests need Docker (testcontainers, CS-002).
  local -a suites=(tests/unit)
  if has_python_tests "${BACKEND}/tests/integration"; then
    suites+=(tests/integration)
  else
    inactive "backend: integration tests" "no backend/tests/integration/test_*.py yet; CS-002 adds them"
  fi
  step "backend: tests + coverage >= ${BACKEND_COVERAGE_MIN}%" \
    uv run --locked pytest "${suites[@]}" --cov --cov-report=term-missing \
    --cov-fail-under="${BACKEND_COVERAGE_MIN}"

  local glob matched
  for glob in "${BACKEND_FULL_COVERAGE_GLOBS[@]}"; do
    matched="$(compgen -G "${BACKEND}/${glob}" || true)"
    if [[ -n "${matched}" ]]; then
      step "backend: coverage 100% on ${glob}" \
        uv run --locked coverage report --include="${glob}" --fail-under=100
    else
      inactive "backend: coverage 100% on ${glob}" "module not present yet"
    fi
  done

  if [[ -f "${BACKEND}/alembic.ini" ]]; then
    step "backend: alembic upgrade head" uv run --locked alembic upgrade head
    step "backend: alembic check" uv run --locked alembic check
    step "backend: alembic downgrade -1" uv run --locked alembic downgrade -1
    step "backend: alembic upgrade head (round trip)" uv run --locked alembic upgrade head
  elif [[ -d "${BACKEND}/alembic" ]]; then
    fail "backend/alembic exists without backend/alembic.ini"
  else
    inactive "backend: alembic round trip" "no backend/alembic.ini yet; CS-002 adds it"
  fi

  step "backend: pip-audit" bash -c \
    'uv export --locked --all-groups --no-hashes --no-emit-project --format requirements-txt \
       | uv run --locked pip-audit --strict --no-deps --disable-pip -r /dev/stdin'
}

# ---------------------------------------------------------------- mobile

mobile_present() {
  if [[ -f "${MOBILE}/package.json" ]]; then
    return 0
  fi
  # Without package.json the directory may only hold docs. Anything else means a
  # half-scaffolded app that would otherwise escape the gates.
  local stray
  stray="$(find "${MOBILE}" -type f ! -name '*.md' ! -name '.gitkeep' -print -quit 2>/dev/null || true)"
  [[ -z "${stray}" ]] || fail "mobile/ has source files (${stray#"${REPO_ROOT}"/}) but no package.json"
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
    inactive "mobile: tsc, eslint, prettier, jest" "no mobile/package.json yet; CS-003 activates them"
    return 0
  fi
  mobile_install
  mobile_static
  step "mobile: jest" npx --no-install jest --ci
}

mobile_full() {
  if ! mobile_present; then
    inactive "mobile: tsc, eslint, prettier, jest + coverage, expo-doctor, npm audit" \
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
  if [[ ! -f "${BACKEND}/app/main.py" ]]; then
    [[ ! -e "${REPO_ROOT}/contract/openapi.json" ]] ||
      fail "contract/openapi.json exists but backend/app/main.py (its generator) does not"
    inactive "contract: OpenAPI + client drift" "no backend/app/main.py yet; CS-002 activates it"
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
  step "security: gitleaks canary (scanner detects a planted secret)" \
    "${REPO_ROOT}/scripts/ci/gitleaks.sh" canary
  step "security: gitleaks (full git history)" "${REPO_ROOT}/scripts/ci/gitleaks.sh" history
}

# ---------------------------------------------------------------- main

summary() {
  echo
  echo "================ gates.sh ${MODE} ${AREA}: PASSED ================"
  echo "ran ${#RAN[@]} step(s):"
  local item
  for item in "${RAN[@]}"; do echo "  ok  ${item}"; done
  if [[ ${#INACTIVE[@]} -gt 0 ]]; then
    echo "not active yet (staged activation, turns on automatically):"
    for item in "${INACTIVE[@]}"; do echo "  --  ${item}"; done
  fi
}

MODE="${1:-}"
AREA="${2:-all}"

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
