"""Advisory storage review. Never return environment values or file contents."""
import re
from pathlib import PurePosixPath
import yaml


def mount_info(value):
    if isinstance(value, str):
        parts = re.split(r':(?![^{}]*\})', value)
        if len(parts) not in (2, 3):
            return None
        source, target = parts[:2]
        readonly = len(parts) == 3 and 'ro' in parts[2].split(',')
    elif isinstance(value, dict) and value.get('type') in ('volume', 'bind'):
        source, target, readonly = value.get('source'), value.get('target'), value.get('read_only')
    else:
        return None
    if not source or readonly or not isinstance(target, str) or not target.startswith('/') or target.endswith('.sock'):
        return None
    return target[:160]


def review(files):
    services, skipped = [], []
    for f in files:
        path = f.get('path', '')
        if not re.fullmatch(r'(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml', PurePosixPath(path).name.lower()):
            continue
        try:
            spec = yaml.safe_load(f['contents'])
            for name, cfg in spec['services'].items():
                mounts = [t for m in (cfg.get('volumes') or []) if (t := mount_info(m))]
                image = str(cfg.get('image', '')).split('/')[-1].split(':')[0].lower()
                expected = {'postgres':'/var/lib/postgresql', 'mysql':'/var/lib/mysql',
                            'mariadb':'/var/lib/mysql', 'mongo':'/data/db', 'redis':'/data'}.get(image)
                warning = 'no_writable_mount' if not mounts else 'verify_application_writes'
                if expected and not any(t == expected or t.startswith(expected+'/') for t in mounts):
                    warning = 'check_database_directory'
                services.append(dict(file=path, service=str(name)[:100], writable_targets=mounts[:12],
                                     review=warning, check_image_specific_path=expected))
                if len(services) >= 32:
                    return dict(services=services, incomplete=True)
        except (KeyError, TypeError, AttributeError, yaml.YAMLError, RecursionError, ValueError):
            skipped.append(path)
    return dict(services=services, unreadable=skipped[:8], incomplete=bool(skipped or not services),
                scope='Sampled Compose files only. Check managed attachments and actual writes separately.')
