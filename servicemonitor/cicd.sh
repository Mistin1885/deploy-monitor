#!/usr/bin/env bash
# Canonical CI/CD entry point. Machine-local wrappers call this script.
set -euo pipefail
DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec python3 "$DEPLOY_DIR/cicd.py" "$@"
