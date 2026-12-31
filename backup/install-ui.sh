#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

# Check capabilities, including tools installed outside apt. Never run apt here.
check_dependencies() {
  local mode="$1" version python
  local -a packages=() docker_packages=()
  command -v flock >/dev/null || packages+=(util-linux)
  command -v systemctl >/dev/null || packages+=(systemd)
  if ! /usr/bin/python3 -I -c 'import sys; sys.exit(sys.version_info < (3,12))' 2>/dev/null; then
    echo 'WARNING: system Python 3.12+ is required.' >&2
    packages+=(python3)
  fi
  version="$(restic version 2>/dev/null || true)"
  if ! [[ $version =~ ^restic[[:space:]]+([0-9]+\.[0-9]+\.[0-9]+) ]] ||
      ! dpkg --compare-versions "${BASH_REMATCH[1]}" ge 0.16.4; then
    echo 'WARNING: restic 0.16.4+ is required.' >&2
    packages+=(restic)
  fi
  if ! curl -q --help all 2>/dev/null | grep -- '--aws-sigv4' >/dev/null; then
    echo 'WARNING: curl with --aws-sigv4 is required for R2.' >&2
    packages+=(curl)
  fi
  command -v docker >/dev/null || docker_packages+=(docker-ce docker-ce-cli containerd.io)
  if [[ "$mode" == --check-deploy ]]; then
    command -v git >/dev/null || packages+=(git)
    if (( EUID != 0 )) && ! command -v sudo >/dev/null; then packages+=(sudo); fi
    python="${ASSISTANT_PYTHON:-python3}"
    if ! command -v uv >/dev/null &&
       ! "${ASSISTANT_TEST_ENV:-../.dev/assistant-venv}/bin/python" -m pip --version &>/dev/null &&
       ! "$python" -c 'import venv, ensurepip' &>/dev/null; then
      packages+=(python3-venv)
      [[ $python == python3 ]] || echo "WARNING: install matching venv support for $python." >&2
    fi
    docker compose version &>/dev/null || docker_packages+=(docker-compose-plugin)
    docker buildx version &>/dev/null || docker_packages+=(docker-buildx-plugin)
  fi
  if (( ${#packages[@]} + ${#docker_packages[@]} )); then
    {
      echo "WARNING: missing or incompatible packages: ${packages[*]} ${docker_packages[*]}"
      echo 'Debian/Ubuntu: copy the commands below, then retry. No packages were installed.'
      echo 'sudo apt-get update'
      if (( ${#packages[@]} )); then echo "sudo apt-get install -y ${packages[*]}"; fi
      if (( ${#docker_packages[@]} )); then
        echo "# Docker CE packages require Docker's official apt repository. Do not mix Docker distributions."
        echo "sudo apt-get install -y ${docker_packages[*]}"
      fi
      echo 'If apt offers older versions, use a supported OS or an approved newer package source.'
    } >&2
    return 1
  fi
  [[ -d /run/systemd/system ]] || { echo 'WARNING: the Backup Agent requires a systemd host.' >&2; return 1; }
}

case "${1:-}" in
  --check-deploy) check_dependencies --check-deploy; exit 0 ;;
  '') ;;
  *) echo 'Usage: install-ui.sh [--check-deploy]' >&2; exit 2 ;;
esac
[[ $EUID == 0 ]] || { echo 'Run as root'; exit 1; }
check_dependencies install
unit=dm-backup-ui.service
dest=/opt/dm-backup
state=/var/lib/dm-backup-ui
install -d -m 700 "$state"
# New agents take a shared lock while accepting work. Check the persisted
# running flag as well, including on upgrade from a pre-lock agent.
exec 9<"$state"
flock -n 9 || { echo 'Backup Agent is busy. Retry after the current operation.' >&2; exit 1; }
if systemctl is-active --quiet "$unit"; then
  /usr/bin/python3 -I - "$state/settings.json" <<'PY'
import json, pathlib, sys
path = pathlib.Path(sys.argv[1])
if path.exists() and json.loads(path.read_text()).get("job", {}).get("status") == "Running":
    sys.exit("Backup Agent has a running job. Retry after it finishes.")
PY
fi
install -d -m 700 "$dest"
install -m 700 backup.py runner.py "$dest/"
for file in defaults.json rules.json; do
  # Keep a baseline to distinguish local changes from shipped defaults.
  if [[ ! -e "$dest/$file" ]] || cmp -s "$dest/$file" "$file" ||
     cmp -s "$dest/$file" "$dest/$file.dist"; then
    install -m 600 "$file" "$dest/$file"
  else
    echo "Preserved custom $dest/$file. Review $dest/$file.dist for upstream changes."
  fi
  install -m 600 "$file" "$dest/$file.dist"
done
install -m 644 "$unit" /etc/systemd/system/
systemctl daemon-reload
systemctl enable "$unit"
systemctl restart "$unit"
systemctl is-active "$unit"
/usr/bin/python3 -I - <<'PY'
import json, socket, sys, time
for _ in range(30):
    try:
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(1)
            client.connect("/run/dm-backup-ui/control.sock")
            client.sendall(b'{"op":"status"}\n')
            with client.makefile("rb") as response:
                status = json.load(response)
            if status.get("restic") and status.get("local_policy"):
                print("Backup Agent ready")
                break
    except (OSError, ValueError):
        pass
    time.sleep(.2)
else:
    sys.exit("Backup Agent is not ready. Check sudo journalctl -u dm-backup-ui.service -n 60 --no-pager")
PY
