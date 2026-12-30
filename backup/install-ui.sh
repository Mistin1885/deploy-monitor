#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
[[ $EUID == 0 ]] || { echo 'Run as root'; exit 1; }
command -v docker >/dev/null
curl --help all 2>/dev/null | grep -- '--aws-sigv4' >/dev/null || { echo 'Install curl with AWS SigV4 support first'; exit 1; }
command -v restic >/dev/null || { echo 'Install restic 0.16.4+ first'; exit 1; }
install -d -m 700 /opt/dm-backup
install -m 700 backup.py runner.py /opt/dm-backup/
install -m 600 defaults.json rules.json /opt/dm-backup/
install -m 644 dm-backup-ui.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now dm-backup-ui.service
systemctl is-active dm-backup-ui.service
