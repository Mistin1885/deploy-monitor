#!/usr/bin/env bash
set -euo pipefail
if (( $# > 1 )); then
  echo 'Expected one command only; extra Docker flags are not accepted.' >&2
  exit 2
fi
DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$DEPLOY_DIR/.." && pwd)"
export SOURCE_REVISION="$(git -C "$REPO_DIR" rev-parse HEAD)"
if [[ -n "$(git -C "$REPO_DIR" status --porcelain)" ]]; then SOURCE_REVISION+="-dirty"; fi
printf 'Configured source: %s\nRevision: %s\nCompose: %s\n' "$REPO_DIR" "$SOURCE_REVISION" "$DEPLOY_DIR/compose.yaml"
if [[ "${1:-status}" == source ]]; then exit 0; fi
if [[ ! -f "$DEPLOY_DIR/.env" ]]; then
  echo 'Missing .env. Run komodo-bootstrap/bootstrap.sh --prepare-only first.' >&2
  exit 1
fi
compose=(docker compose --project-name servicemonitor-komodo --project-directory "$DEPLOY_DIR" --env-file "$DEPLOY_DIR/.env" -f "$DEPLOY_DIR/compose.yaml")
case "${1:-status}" in
  up|up-source|start)
    docker info >/dev/null
    BU18_CORE_PORT="$(python3 "$DEPLOY_DIR/preflight.py")"
    export BU18_CORE_PORT
    "${compose[@]}" up -d --build
    ;;
  stop) "${compose[@]}" stop ;;
  down)
    echo 'Removing ServiceMonitor containers and network; keeping volumes, images and credentials.'
    "${compose[@]}" down --remove-orphans
    ;;
  verify) python3 "$DEPLOY_DIR/verify.py" ;;
  status) "${compose[@]}" ps ;;
  logs) "${compose[@]}" logs --tail=100 -f ;;
  config) "${compose[@]}" config --quiet ;;
  *) echo 'Usage: manage.sh {up|up-source|start|stop|down|status|logs|config|source|verify}' >&2; exit 2 ;;
esac
