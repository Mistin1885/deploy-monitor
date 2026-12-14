#!/usr/bin/env python3
"""Prepare the existing ServiceMonitor fork without changing Git or source files."""
from pathlib import Path
import argparse
import os
import secrets
import subprocess
import sys
REPO = Path(__file__).resolve().parent.parent
ROOT = REPO.parent

def prepare(data: Path):
    top = subprocess.check_output(['git', '-C', str(REPO), 'rev-parse', '--show-toplevel'], text=True).strip()
    if Path(top).resolve() != REPO:
        raise RuntimeError('Expected a Git checkout at deploy-monitor.')
    origin = subprocess.check_output(['git', '-C', str(REPO), 'remote', 'get-url', 'origin'], text=True).strip()
    if origin not in ('git@github.com:Mistin1885/deploy-monitor.git', 'https://github.com/Mistin1885/deploy-monitor.git', 'https://github.com/Mistin1885/deploy-monitor'):
        raise RuntimeError('Unexpected fork origin; review before deployment.')
    deploy = REPO / 'servicemonitor'
    env = deploy / '.env'
    legacy_env = ROOT / 'komodo' / 'servicemonitor' / '.env'
    if not env.exists() and legacy_env.is_file():
        fd = os.open(env, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, 'wb') as output:
            output.write(legacy_env.read_bytes())
        print('Preserved existing deployment credentials (values not printed).')
    if not env.exists():
        # New credentials are generated once and never printed or committed.
        values = {
            'KOMODO_PORT': '9120',
            'KOMODO_HOST': 'http://127.0.0.1:9120',
            'KOMODO_DATABASE_USERNAME': 'komodo',
            'KOMODO_DATABASE_PASSWORD': secrets.token_hex(24),
            'KOMODO_INIT_ADMIN_USERNAME': 'admin',
            'KOMODO_INIT_ADMIN_PASSWORD': secrets.token_hex(20),
            'KOMODO_JWT_SECRET': secrets.token_hex(32),
            'KOMODO_WEBHOOK_SECRET': secrets.token_hex(32),
            'KOMODO_FIRST_SERVER_NAME': 'Local',
            'SERVICE_MONITOR_DATA_DIR': str(data),
            'PERIPHERY_ROOT_DIRECTORY': str(data / 'periphery'),
        }
        if any('\n' in v or '\r' in v or "'" in v for v in values.values()):
            raise RuntimeError('Workspace path contains unsupported dotenv characters.')
        for part in ('backups', 'syncs', 'periphery'):
            (data / part).mkdir(parents=True, exist_ok=True)
        fd = os.open(env, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, 'w') as f:
            f.write('\n'.join(f"{k}=\'{v}\'" for k, v in values.items()) + '\n')
    # Generate assistant secrets once; preserve all existing platform credentials.
    existing = env.read_text()
    missing = [name for name in ('ASSISTANT_BRIDGE_TOKEN', 'ASSISTANT_SECRET_KEY', 'PORTAL_CATALOG_TOKEN')
               if not any(line.startswith(name + '=') for line in existing.splitlines())]
    if missing:
        with env.open('a') as output:
            output.write('\n' + '\n'.join(f"{name}='{secrets.token_hex(32)}'" for name in missing) + '\n')
        env.chmod(0o600)
    print(f'Deployment source: {REPO}')
    print(f'Deployment configuration: {deploy}')
    print('Preparation complete. No containers were changed.')

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-dir', type=Path, default=ROOT / 'runtime',
                        help='Host data directory for a fresh configuration.')
    args = parser.parse_args()
    if not args.data_dir.is_absolute():
        parser.error('--data-dir must be an absolute host path')
    try:
        prepare(args.data_dir)
    except (RuntimeError, OSError, subprocess.CalledProcessError) as error:
        print(f'Preparation stopped: {error}', file=sys.stderr)
        sys.exit(1)
