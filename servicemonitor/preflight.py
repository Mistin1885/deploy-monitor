#!/usr/bin/env python3
"""Choose an available loopback Core port before Compose replaces containers."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys

D = Path(__file__).resolve().parent

def run(args):
    return subprocess.check_output(args, text=True).strip()

def port_available(port, own_core):
    owners = run(['docker', 'ps', '--filter', f'publish={port}', '--format', '{{.ID}}']).splitlines()
    if owners:
        return all(own_core.startswith(owner) for owner in owners)
    with socket.socket() as probe:
        try:
            probe.bind(('127.0.0.1', port))
            return True
        except OSError:
            return False

def main():
    compose = ['docker', 'compose', '--project-name', 'servicemonitor-komodo', '--project-directory', str(D), '--env-file', str(D / '.env'), '-f', str(D / 'compose.yaml')]
    config = json.loads(run(compose + ['config', '--format', 'json']))
    port = int(config['services']['gateway']['environment']['BU18_CORE_PORT'])
    public = int(config['services']['gateway']['environment']['BU18_PORT'])
    own_core = run(compose + ['ps', '-q', 'core'])
    if port != public and port_available(port, own_core):
        print(port)
        return
    # Change only this platform's private Core port. Do not stop unrelated services.
    candidates = (p for p in range(19121, 19221) if p != public and port_available(p, own_core))
    selected = next(candidates, None)
    if selected is None:
        raise RuntimeError('No available internal port in 19121–19220. Set BU18_CORE_PORT to a free loopback port.')
    env = D / '.env'
    lines = [line for line in env.read_text().splitlines() if not line.lstrip().startswith('BU18_CORE_PORT=')]
    lines.append(f"BU18_CORE_PORT='{selected}'")
    temporary = D / '.env.pending'
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write('\n'.join(lines) + '\n')
        f.flush()
        os.fsync(f.fileno())
    os.replace(temporary, env)
    print(f'Core port {port} is occupied; using 127.0.0.1:{selected}. Public port remains {public}.', file=sys.stderr)
    print(selected)

if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(f'Port check failed: {error}', file=sys.stderr)
        sys.exit(1)
