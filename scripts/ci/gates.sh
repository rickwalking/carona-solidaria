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
#      app/main.py, Alembic config without the migration round-trip test, a mobile app
#      without an orval config).
#   2. scripts/ci/active-gates lists every gate already activated: a listed gate that
#      reports NOT ACTIVE fails, and a gate that runs without being listed fails too (so
#      the activating story must record it).
#   3. Thresholds, test paths and coverage settings live here and in
#      scripts/ci/coverage.rc, not in the packages they police. They may only rise.
set -euo pipefail

BACKEND_COVERAGE_MIN=85
MOBILE_COVERAGE_MIN=70
# High-risk mobile code (token handling, CS-003 plan section 13): lines, per path under
# mobile/. A directory entry holds for its files together. jest fails if a path is gone.
MOBILE_HIGH_RISK_COVERAGE_MIN=90
MOBILE_HIGH_RISK_PATHS=("./src/lib/session/" "./src/api/client.ts")
# 100% coverage (plan section 7; statement + branch, see scripts/ci/coverage.rc) on the Membership approval gate and the Caronas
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
# pytest flags owned by the gates. They reset addopts and the collection settings, so
# package config cannot deselect tests or disable plugins behind the gate's back; on top,
# assert_all_tests_collected fails if any committed test file is not collected (which
# also catches conftest `collect_ignore` and collection hooks).
PYTEST_FLAGS=(
  -o addopts= -o testpaths=tests -o python_files=test_*.py -o python_classes=Test*
  -o python_functions=test_* -o "norecursedirs=.* *.egg build dist node_modules venv"
  -o xfail_strict=true
  --strict-markers --strict-config -ra
)

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND="${REPO_ROOT}/backend"
MOBILE="${REPO_ROOT}/mobile"
COVERAGE_RC="${REPO_ROOT}/scripts/ci/coverage.rc"
ACTIVE_GATES="${REPO_ROOT}/scripts/ci/active-gates"

RAN=()
INACTIVE=()
MATCHES=""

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

require_listed() {
  # require_listed <key> <name>: an active gate must be recorded in scripts/ci/active-gates.
  is_activated "$1" ||
    fail "$2 is active: add \`$1\` to scripts/ci/active-gates in this change (see the file header)"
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
  # Files git would commit under a path (tracked or untracked, not ignored) that exist in
  # the working tree. A git failure aborts the gate (no silent empty list).
  local listed f
  listed="$(git -C "${REPO_ROOT}" ls-files --cached --others --exclude-standard -- "$@")" ||
    fail "git ls-files failed"
  while IFS= read -r f; do
    [[ -n "${f}" && -e "${REPO_ROOT}/${f}" ]] && echo "${f}"
  done <<<"${listed}"
  return 0
}

# ---------------------------------------------------------------- backend

backend_sync() {
  [[ -f "${BACKEND}/pyproject.toml" ]] || fail "backend/pyproject.toml is missing"
  cd "${BACKEND}"
  step "backend: uv sync --locked" uv sync --locked
}

backend_static() {
  step "backend: tool config policy self-test" uv run --locked pytest "${PYTEST_FLAGS[@]}" \
    -p no:cacheprovider --rootdir "${REPO_ROOT}/scripts/ci" "${REPO_ROOT}/scripts/ci/tests"
  step "backend: tool config policy" uv run --locked python "${REPO_ROOT}/scripts/ci/check_tool_config.py" .
  step "backend: ruff check" uv run --locked ruff check .
  step "backend: ruff format --check" uv run --locked ruff format --check .
  # Targets come from [tool.mypy] files, which check_tool_config.py requires to include
  # app and tests (it may grow, e.g. to alembic/).
  step "backend: mypy --strict" uv run --locked mypy --strict
  step "backend: import-linter" uv run --locked lint-imports
}

find_backend_python() {
  # find_backend_python <ERE>: sets MATCHES to the committable backend .py files whose
  # content matches (newline-separated, repo-relative). Call it directly, not inside
  # $(...), so a grep failure aborts the gate. grep exit 1 (no match) is fine.
  local rc=0
  local -a files=()
  MATCHES=""
  while IFS= read -r f; do files+=("${f}"); done < <(tracked_files backend | grep -E '\.py$' || true)
  [[ ${#files[@]} -gt 0 ]] || return 0
  MATCHES="$(cd "${REPO_ROOT}" && grep -l -E "$1" -- "${files[@]}")" || rc=$?
  [[ ${rc} -le 1 ]] || fail "grep failed (exit ${rc}) while detecting gate subjects"
}

backend_declares_dependency() {
  # backend_declares_dependency <name>: the package is in backend/uv.lock (the lock is
  # authoritative, however pyproject.toml spells the requirement).
  grep -qxF "name = \"$1\"" "${BACKEND}/uv.lock"
}

migrations_configured() {
  [[ -f "${BACKEND}/alembic.ini" || -d "${BACKEND}/alembic" || -d "${BACKEND}/migrations" ]] ||
    grep -q '^\[tool\.alembic\]' "${BACKEND}/pyproject.toml" ||
    backend_declares_dependency alembic ||
    { find_backend_python '^[[:space:]]*(from|import)[[:space:]]+alembic' && [[ -n "${MATCHES}" ]]; }
}

assert_all_tests_collected() {
  # assert_all_tests_collected <dir>: every committed test_*.py under <dir> (relative to
  # backend/) must yield at least one collected test.
  local dir="$1" expected collected missing
  expected="$(cd "${REPO_ROOT}" && tracked_files "backend/${dir}" | grep -E '(^|/)test_[^/]*\.py$' |
    sed 's|^backend/||' | sort -u || true)"
  collected="$(uv run --locked pytest "${PYTEST_FLAGS[@]}" --collect-only -q "${dir}" |
    grep '::' | cut -d: -f1 | sort -u || true)"
  missing="$(comm -23 <(echo "${expected}") <(echo "${collected}") | sed '/^$/d')"
  [[ -z "${missing}" ]] || fail "test files not collected by pytest: ${missing//$'\n'/ }"
}

backend_fast() {
  backend_sync
  backend_static
  step "backend: every unit test file is collected" assert_all_tests_collected tests/unit
  step "backend: unit tests" uv run --locked pytest "${PYTEST_FLAGS[@]}" tests/unit
}

backend_full() {
  backend_sync
  backend_static

  if migrations_configured; then
    require_listed migrations "backend: migration round trip"
    [[ -f "${BACKEND}/${MIGRATION_TEST}" ]] ||
      fail "Alembic is configured but backend/${MIGRATION_TEST} (the migration round trip) is missing"
  else
    inactive migrations "backend: migration round trip" "no Alembic config in backend/ yet; CS-002 adds it"
  fi

  # Placement rules for the 100% coverage targets (checked before running tests).
  local approval
  find_backend_python 'def[[:space:]]+get_approved_user\b'
  approval="$(grep -vxF backend/app/modules/membership/deps.py <<<"${MATCHES}" || true)"
  [[ -z "${approval}" ]] ||
    fail "get_approved_user must live in backend/app/modules/membership/deps.py (found in ${approval//$'\n'/ })"

  local privacy
  privacy="$(tracked_files backend/app | grep -E '(^|/)privacy(\.py$|/)' |
    grep -vxF backend/app/modules/caronas/privacy.py || true)"
  [[ -z "${privacy}" ]] ||
    fail "location privacy code must live in backend/app/modules/caronas/privacy.py (found ${privacy//$'\n'/ })"

  # Every test under backend/tests (unit + integration) in one run, with coverage.
  step "backend: every test file is collected" assert_all_tests_collected tests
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
    require_listed "${key}" "backend: coverage 100% on ${file}"
    step "backend: coverage 100% on ${file}" uv run --locked coverage report \
      --rcfile="${COVERAGE_RC}" --include="${file}" --fail-under=100
  done

  step "backend: pip-audit" backend_pip_audit
}

backend_pip_audit() {
  PIP_AUDIT_REQS="$(mktemp)"
  trap 'rm -f "${PIP_AUDIT_REQS}"' EXIT
  uv export --locked --all-groups --no-hashes --no-emit-project --format requirements-txt \
    --output-file "${PIP_AUDIT_REQS}" >/dev/null
  [[ -s "${PIP_AUDIT_REQS}" ]] || fail "uv export produced no requirements to audit"
  uv run --locked pip-audit --strict --no-deps --disable-pip -r "${PIP_AUDIT_REQS}"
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
  step "mobile: every test file is collected" assert_mobile_tests_collected
}

assert_mobile_tests_collected() {
  # Everything in mobile/tests must be run by jest, except its setup and support files, and
  # so must anything that looks like a test elsewhere. A misnamed test fails here.
  local expected collected missing
  expected="$(tracked_files mobile |
    grep -E '^mobile/tests/|\.(test|spec)\.[cm]?[jt]sx?$|/__tests__/' |
    grep -v -E '^mobile/tests/(setup\.ts$|support/)' | sort -u || true)"
  [[ -n "${expected}" ]] || fail "mobile/ has no tests"
  collected="$(npx --no-install jest --ci --listTests | sed "s|^${REPO_ROOT}/||" | sort -u)"
  missing="$(comm -23 <(echo "${expected}") <(echo "${collected}"))"
  [[ -z "${missing}" ]] || fail "test files not collected by jest: ${missing//$'\n'/ }"
}

mobile_activate() {
  require_listed mobile "mobile gates"
}

mobile_fast() {
  if ! mobile_present; then
    inactive mobile "mobile: tsc, eslint, prettier, jest" "no mobile/package.json yet; CS-003 activates them"
    return 0
  fi
  mobile_activate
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
  mobile_activate
  mobile_install
  mobile_static
  local path thresholds="\"global\":{\"lines\":${MOBILE_COVERAGE_MIN}}"
  for path in "${MOBILE_HIGH_RISK_PATHS[@]}"; do
    thresholds+=",\"${path}\":{\"lines\":${MOBILE_HIGH_RISK_COVERAGE_MIN}}"
  done
  # Coverage scope is set here: every app/ and src/ source file counts, generated client
  # excluded, so untested files lower the number even if no test imports them.
  step "mobile: jest + coverage >= ${MOBILE_COVERAGE_MIN}% (high-risk ${MOBILE_HIGH_RISK_COVERAGE_MIN}%)" npx --no-install jest --ci --coverage \
    --collectCoverageFrom='app/**/*.{ts,tsx}' --collectCoverageFrom='src/**/*.{ts,tsx}' \
    --collectCoverageFrom='!src/api/generated/**' --coveragePathIgnorePatterns='/node_modules/' \
    --testPathIgnorePatterns='/node_modules/' \
    --coverageThreshold="{${thresholds}}"
  step "mobile: expo-doctor" npx --no-install expo-doctor
  step "mobile: npm audit (high+)" npm audit --audit-level=high
}

# ---------------------------------------------------------------- contract

contract_full() {
  cd "${REPO_ROOT}"
  local apps
  find_backend_python '^[[:space:]]*(from|import)[[:space:]]+fastapi'
  apps="${MATCHES}"
  if [[ ! -f "${BACKEND}/app/main.py" ]]; then
    [[ -z "${apps}" ]] && ! backend_declares_dependency fastapi ||
      fail "FastAPI is used (${apps//$'\n'/ }) but backend/app/main.py (the contract source) does not exist"
    [[ ! -e "${REPO_ROOT}/contract/openapi.json" ]] ||
      fail "contract/openapi.json exists but backend/app/main.py (its generator) does not"
    inactive contract "contract: OpenAPI + client drift" "no backend app yet; CS-002 activates it"
    return 0
  fi
  require_listed contract "contract: OpenAPI + client drift"
  find_backend_python 'FastAPI\('
  apps="$(grep -vxF backend/app/main.py <<<"${MATCHES}" | grep '^backend/app/' || true)"
  [[ -z "${apps}" ]] || fail "FastAPI apps must be built only in backend/app/main.py (found ${apps//$'\n'/ })"
  # Once the mobile app exists, its generated client is part of the contract.
  local orval
  orval="$(compgen -G "${MOBILE}/orval.config.*" || true)"
  if [[ -f "${MOBILE}/package.json" && -z "${orval}" ]]; then
    fail "mobile/package.json exists but no mobile/orval.config.* generates the API client"
  fi
  if [[ -d "${MOBILE}/src/api/generated" && -z "${orval}" ]]; then
    fail "mobile/src/api/generated exists without a mobile/orval.config.*"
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
git -C "${REPO_ROOT}" rev-parse --is-inside-work-tree >/dev/null 2>&1 ||
  fail "must run inside a git work tree (subject detection reads the git index)"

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
