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

# .gitleaks.toml is pinned: any edit (disabledRules, allowlists in any TOML spelling,
# an [extend] path, a rule that shadows a default id) changes the hash and fails here,
# so it can only land together with a reviewed edit of this high-risk script.
GITLEAKS_CONFIG_SHA256="8ce6d5e44e5a19babac3b2cf67a422491d8529ca0ff8052dd2564bc5bc21c5a3"

check_policy() {
  local ignores actual
  ignores="$(git -C "${REPO_ROOT}" ls-files --cached --others --exclude-standard | grep -E '(^|/)\.gitleaksignore$' || true)"
  if [[ -n "${ignores}" ]]; then
    echo "gitleaks.sh: .gitleaksignore files are not allowed: ${ignores//$'\n'/ }" >&2
    exit 1
  fi
  actual="$(sha256_of "${CONFIG}")"
  if [[ "${actual}" != "${GITLEAKS_CONFIG_SHA256}" ]]; then
    echo "gitleaks.sh: .gitleaks.toml changed (sha256 ${actual}); rules may only be added," >&2
    echo "  never disabled or allowlisted. Review the change and update GITLEAKS_CONFIG_SHA256." >&2
    exit 1
  fi
}

rand() {
  # rand <charset> <length>: random string (the canary secrets are generated per run).
  LC_ALL=C tr -dc "$1" </dev/urandom | head -c "$2" || true
}

plant() {
  # plant <file> <content>: write a canary file inside the throwaway repo.
  mkdir -p "$(dirname "${CANARY_DIR}/$1")"
  printf '%s\n' "$2" >"${CANARY_DIR}/$1"
}

run_canary() {
  # Builds a throwaway repo with freshly generated secret-shaped strings (never real
  # credentials, never stored in this repo) from several rule families, planted in
  # several file types and directories, and requires gitleaks, with the project config
  # and scan flags, to report every file with the expected rule. Guards against config
  # edits that silence the scanner for some rules, paths or extensions.
  local bin="$1" rc report expected pair key_body
  CANARY_DIR="$(mktemp -d)"
  git -C "${CANARY_DIR}" init -q
  # Assembled from parts so this script never contains a literal key header.
  key_body="$(rand 'A-Za-z0-9+/' 64)"
  plant settings.env "GITHUB_TOKEN=ghp_$(rand 'A-Za-z0-9' 36)"
  plant backend/app/core/settings.py "aws_key = \"AKIA$(rand 'A-Z2-7' 16)\""
  plant mobile/src/lib/config.ts "export const slack = \"xoxb-$(rand '0-9' 12)-$(rand '0-9' 12)-$(rand 'A-Za-z0-9' 24)\";"
  plant contract/fixtures/data.json "{\"token\": \"ghp_$(rand 'A-Za-z0-9' 36)\"}"
  plant docs/notes.md "-----BEGIN RSA PRIV""ATE KEY-----
${key_body}
${key_body}
-----END RSA PRIV""ATE KEY-----"
  plant .github/workflows/deploy.yml "env:
  GITHUB_TOKEN: ghp_$(rand 'A-Za-z0-9' 36)"
  expected="settings.env,github-pat
backend/app/core/settings.py,aws-access-token
mobile/src/lib/config.ts,slack-bot-token
contract/fixtures/data.json,github-pat
docs/notes.md,private-key
.github/workflows/deploy.yml,github-pat"
  git -C "${CANARY_DIR}" add -A
  set +e
  (cd "${CANARY_DIR}" && "${bin}" git --pre-commit --staged "${SCAN_FLAGS[@]}" --log-level error \
    --report-format csv --report-path "${CANARY_DIR}/report.csv" .)
  rc=$?
  set -e
  report="$(tail -n +2 "${CANARY_DIR}/report.csv" | awk -F, '{print $3 "," $1}' | sort -u)"
  rm -rf "${CANARY_DIR}"
  if [[ ${rc} -ne 1 ]]; then
    echo "gitleaks.sh canary: expected exit 1 (leaks found) on planted secrets, got ${rc}" >&2
    exit 1
  fi
  while IFS= read -r pair; do
    if ! grep -qxF -- "${pair}" <<<"${report}"; then
      echo "gitleaks.sh canary: planted secret not detected (file,rule): ${pair}" >&2
      exit 1
    fi
  done <<<"${expected}"
  echo "gitleaks.sh canary: all $(wc -l <<<"${expected}") planted secrets detected by their rules, scanner is live"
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
