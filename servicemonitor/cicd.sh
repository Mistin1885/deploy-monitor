#!/usr/bin/env bash
# Canonical CI/CD entry point. Machine-local wrappers call this script.
set -euo pipefail
DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# Print copyable prerequisites even when system Python or Git is missing.
if [[ " $* " == *" deploy "* && " $* " != *" --skip-backup-agent "* ]]; then
  bash "$DEPLOY_DIR/../backup/install-ui.sh" --check-deploy
fi
exec python3 "$DEPLOY_DIR/cicd.py" "$@"
