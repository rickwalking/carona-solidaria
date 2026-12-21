#!/usr/bin/env bash
# Pinned gitleaks runner shared by pre-commit, scripts/ci/gates.sh and CI.
#
#   scripts/ci/gitleaks.sh staged    scan staged changes (pre-commit hook)
#   scripts/ci/gitleaks.sh history   scan the whole git history (gates full / CI)
#   scripts/ci/gitleaks.sh canary    prove the scanner still fails on a planted secret
#
# The binary is downloaded once into the user cache and verified against the
# SHA-256 pinned below. Bumping the version means updating every checksum.
set -euo pipefail

GITLEAKS_VERSION="8.30.1"

# Checksums from gitleaks_${GITLEAKS_VERSION}_checksums.txt (a case, not an
# associative array, so it runs on macOS bash 3.2).
expected_sha256() {
  case "$1" in
    linux_x64) echo "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb" ;;
    linux_arm64) echo "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080" ;;
    darwin_x64) echo "dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709" ;;
    darwin_arm64) echo "b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5" ;;
    *) return 1 ;;
  esac
}

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONFIG="${REPO_ROOT}/.gitleaks.toml"

platform() {
  local os arch
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) echo "gitleaks.sh: unsupported OS $(uname -s)" >&2; exit 2 ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) echo "gitleaks.sh: unsupported arch $(uname -m)" >&2; exit 2 ;;
  esac
  echo "${os}_${arch}"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

ensure_binary() {
  local plat dir bin tarball url expected actual tmp
  plat="$(platform)"
  dir="${XDG_CACHE_HOME:-${HOME}/.cache}/carona-solidaria/tools/gitleaks-${GITLEAKS_VERSION}-${plat}"
  bin="${dir}/gitleaks"
  if [[ -x "${bin}" ]]; then
    echo "${bin}"
    return
  fi
  expected="$(expected_sha256 "${plat}")"
  tarball="gitleaks_${GITLEAKS_VERSION}_${plat}.tar.gz"
  url="https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/${tarball}"
  tmp="$(mktemp -d)"
  echo "gitleaks.sh: downloading gitleaks ${GITLEAKS_VERSION} (${plat})" >&2
  curl -fsSL --retry 3 -o "${tmp}/${tarball}" "${url}"
  actual="$(sha256_of "${tmp}/${tarball}")"
  if [[ "${actual}" != "${expected}" ]]; then
    echo "gitleaks.sh: checksum mismatch for ${tarball}: got ${actual}, want ${expected}" >&2
    exit 2
  fi
  tar -xzf "${tmp}/${tarball}" -C "${tmp}" gitleaks
  mkdir -p "${dir}"
  install -m 0755 "${tmp}/gitleaks" "${bin}"
  rm -rf "${tmp}"
  echo "${bin}"
}

# Flags for every scan: inline `gitleaks:allow` comments are ignored and the ignore
# file path points at an empty directory, so findings can only be silenced by a
# reviewed change to .gitleaks.toml (which check_policy restricts further).
EMPTY_DIR="$(mktemp -d)"
trap 'rm -rf "${EMPTY_DIR}"' EXIT
SCAN_FLAGS=(--redact --no-banner --ignore-gitleaks-allow --gitleaks-ignore-path "${EMPTY_DIR}" --config "${CONFIG}")

check_policy() {
  # No ignore files and no allowlists: both silence findings without touching the
  # rules, and the canary below would not notice them.
  local ignores
  ignores="$(git -C "${REPO_ROOT}" ls-files --cached --others --exclude-standard | grep -E '(^|/)\.gitleaksignore$' || true)"
  if [[ -n "${ignores}" ]]; then
    echo "gitleaks.sh: .gitleaksignore files are not allowed: ${ignores//$'\n'/ }" >&2
    exit 1
  fi
  if grep -v -E '^[[:space:]]*#' "${CONFIG}" | grep -qiE 'allowlist|baseline'; then
    echo "gitleaks.sh: .gitleaks.toml must not define allowlists; fix the finding instead" >&2
    exit 1
  fi
}

run_canary() {
  # Builds a throwaway repo with freshly generated GitHub-token-shaped strings (never
  # real credentials, never stored in this repo) planted in several file types and
  # directories, and requires gitleaks, with the project config and scan flags, to
  # report every one of them. Guards against a config edit that silences the scanner
  # for some paths or extensions.
  local bin="$1" work rc found f
  local -a planted=(
    "settings.env"
    "backend/app/core/settings.py"
    "mobile/src/lib/config.ts"
    "contract/fixtures/data.json"
    "docs/notes.md"
    ".github/workflows/deploy.yml"
  )
  work="$(mktemp -d)"
  git -C "${work}" init -q
  for f in "${planted[@]}"; do
    mkdir -p "$(dirname "${work}/${f}")"
    printf 'github_token = "ghp_%s"\n' \
      "$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 36 || true)" >"${work}/${f}"
  done
  git -C "${work}" add -A
  set +e
  (cd "${work}" && "${bin}" git --pre-commit --staged "${SCAN_FLAGS[@]}" --log-level error \
    --report-format csv --report-path "${work}/report.csv" .)
  rc=$?
  set -e
  found="$(cut -d, -f3 "${work}/report.csv" | tail -n +2 | sort -u)"
  rm -rf "${work}"
  if [[ ${rc} -ne 1 ]]; then
    echo "gitleaks.sh canary: expected exit 1 (leaks found) on planted secrets, got ${rc}" >&2
    exit 1
  fi
  for f in "${planted[@]}"; do
    if ! grep -qxF -- "${f}" <<<"${found}"; then
      echo "gitleaks.sh canary: planted secret in ${f} was not detected" >&2
      exit 1
    fi
  done
  echo "gitleaks.sh canary: all ${#planted[@]} planted secrets detected, scanner is live"
}

main() {
  local mode="${1:-}" bin
  bin="$(ensure_binary)"
  check_policy
  case "${mode}" in
    staged)
      cd "${REPO_ROOT}"
      "${bin}" git --pre-commit --staged "${SCAN_FLAGS[@]}" .
      ;;
    history)
      cd "${REPO_ROOT}"
      "${bin}" git "${SCAN_FLAGS[@]}" .
      ;;
    canary)
      run_canary "${bin}"
      ;;
    *)
      echo "usage: $0 staged|history|canary" >&2
      exit 2
      ;;
  esac
}

main "$@"
