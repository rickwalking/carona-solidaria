#!/usr/bin/env bash
# `make contract`: regenerate the API contract and the mobile client from the backend.
#
#   1. contract/openapi.json  <- backend app factory (app.main:create_app), sorted JSON
#   2. mobile/src/api/generated/** <- orval, when mobile/orval.config.ts exists
#
# Commit both outputs after any API change (CLAUDE.md rule 5). gates.sh full contract
# reruns this and fails on any diff. Wired fully by CS-002 (backend) and CS-003 (orval).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ ! -f "${REPO_ROOT}/backend/app/main.py" ]]; then
  echo "contract.sh: backend/app/main.py does not exist yet (CS-002); nothing to generate." >&2
  exit 0
fi

mkdir -p "${REPO_ROOT}/contract"
(
  cd "${REPO_ROOT}/backend"
  uv run --locked python -c '
import json, sys
from app.main import create_app
json.dump(create_app().openapi(), sys.stdout, indent=2, sort_keys=True, ensure_ascii=False)
sys.stdout.write("\n")
' >"${REPO_ROOT}/contract/openapi.json.tmp"
)
mv "${REPO_ROOT}/contract/openapi.json.tmp" "${REPO_ROOT}/contract/openapi.json"
echo "contract.sh: wrote contract/openapi.json"

if [[ -f "${REPO_ROOT}/mobile/orval.config.ts" ]]; then
  (cd "${REPO_ROOT}/mobile" && npx --no-install orval --config orval.config.ts)
  echo "contract.sh: regenerated mobile/src/api/generated"
else
  echo "contract.sh: mobile/orval.config.ts does not exist yet (CS-003); client not generated."
fi
