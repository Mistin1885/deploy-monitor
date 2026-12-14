#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 || ! "${1:-}" =~ ^(start|stop|status)$ ]]; then
  echo 'Usage: bash deploy/deploy.sh {start|stop|status}' >&2
  exit 2
fi

repo_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
platform_dir="$repo_dir/servicemonitor"

case "$1" in
  start)
    if [[ ! -e "$platform_dir/.env" ]]; then
      if [[ -f "$repo_dir/../komodo/servicemonitor/.env" ]]; then
        python3 "$platform_dir/prepare.py"
      else
        data_root=/data/internal_service
        for directory in "$data_root/deploy_monitor" "$data_root/deploy_service"; do
          if [[ ! -d "$directory" ]] && ! mkdir -p -- "$directory" 2>/dev/null; then
            sudo install -d -o "$(id -u)" -g "$(id -g)" -- "$directory"
          fi
        done
        python3 "$platform_dir/prepare.py" --data-dir "$data_root/deploy_monitor"
      fi
    fi
    ;;
  status)
    if [[ ! -e "$platform_dir/.env" ]]; then
      echo 'Deploy Monitor has no local configuration yet. Run bash deploy/deploy.sh start.'
      exit 0
    fi
    ;;
esac

exec bash "$platform_dir/manage.sh" "$1"
