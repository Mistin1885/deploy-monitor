#!/usr/bin/env bash
set -euo pipefail
DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
case "${1:-}" in
  ''|--source) python3 "$DEPLOY_DIR/prepare.py"; exec bash "$DEPLOY_DIR/manage.sh" up ;;
  --prepare-only) exec python3 "$DEPLOY_DIR/prepare.py" ;;
  *) echo 'Usage: bootstrap.sh [--prepare-only|--source]' >&2; exit 2 ;;
esac
