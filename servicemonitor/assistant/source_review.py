"""Source evidence and narrowly scoped, reviewable symlink repairs."""
import base64
from pathlib import PurePosixPath
from urllib.parse import quote


def source_path(path):
    # Git paths can contain spaces; never accept traversal, metadata or controls.
    if (not isinstance(path, str) or not path or len(path) > 500 or path.startswith('/')
            or '\\' in path or any(ord(c) < 32 or ord(c) == 127 for c in path)
            or any(p in ('', '.', '..', '.git') for p in path.split('/'))):
        raise ValueError('Source path must stay inside the repository and outside .git')
    return path


def inspect_links(gh, tree):
    entries = {e['path']: e for e in tree.get('tree', [])}
    links = [e for e in entries.values() if e.get('mode') == '120000']
    targets = {}
    for e in links[:32]:
        try:
            source_path(e['path'])
            blob = gh.request('git/blobs/' + e['sha'])
            if blob.get('size', 0) > 4096: raise ValueError('Link target is too long')
            targets[e['path']] = base64.b64decode(blob.get('content', ''), validate=False).decode('utf-8')
        except (ValueError, UnicodeDecodeError):
            continue

    def resolve(path):
        parts = path.split('/'); resolved = []; followed = set()
        while parts:
            part = parts.pop(0)
            if part in ('', '.'): continue
            if part == '..':
                if not resolved: return 'external', ''
                resolved.pop(); continue
            if part == '.git': return 'external', ''
            resolved.append(part)
            name = '/'.join(resolved)
            entry = entries.get(name)
            if not entry: return ('uninspected' if tree.get('truncated') else 'broken'), name
            if entry.get('mode') == '120000':
                if name in followed or len(followed) >= 40: return 'cyclic', name
                followed.add(name)
                if name not in targets: return 'uninspected', name
                target = targets[name]
                if not target or target.startswith('/') or '\\' in target or any(ord(c) < 32 for c in target):
                    return 'external', ''
                resolved.pop(); parts = target.split('/') + parts
            elif parts and entry.get('type') != 'tree':
                return 'broken', name
        return 'safe', '/'.join(resolved)

    result = []
    for e in links:
        status, resolved = resolve(e['path'])
        result.append(dict(path=e['path'], sha=e['sha'], target=targets.get(e['path'], ''),
                           status=status, resolved=resolved,
                           target_mode=entries.get(resolved, {}).get('mode', ''),
                           guidance='Preserve this internal link; no repository change is needed.' if status == 'safe'
                           else 'Review removal or replacement of this exact link before changing source.'))
    return result


def is_deployment_file(path):
    name = PurePosixPath(path).name.lower()
    return name.startswith('dockerfile') or ('compose' in name and name.endswith(('.yaml', '.yml')))


def inspection_priority(path):
    name = PurePosixPath(path).name.lower()
    return (0 if is_deployment_file(path) or name == '.gitmodules' else
            1 if name in ('readme.md', '.env.example', '.dockerignore') else 2,
            path.count('/'), len(path), path)


def deployment_candidates(paths):
    result = []
    for path in sorted(paths, key=inspection_priority):
        name = PurePosixPath(path).name.lower()
        if not is_deployment_file(path):
            continue
        test_only = any(token in path.lower() for token in ('playwright', 'test', 'benchmark', 'screenshot'))
        result.append(dict(path=path, kind='dockerfile' if name.startswith('dockerfile') else 'compose',
                           purpose='test/development candidate' if test_only else 'needs content review',
                           guidance='Read services, build contexts, mounts and start commands before selecting; a filename alone is not readiness.'))
    return result[:60]


def prepare_repairs(gh, inspection, choices):
    if not isinstance(choices, list) or not 1 <= len(choices) <= 12:
        raise ValueError('Choose 1–12 inspected symlinks to repair')
    links = {e['path']: e for e in inspection.get('symlinks', [])}
    out = []; seen = set()
    for choice in choices:
        if not isinstance(choice, dict) or set(choice) != {'path', 'operation', 'reason'}:
            raise ValueError('Each repair needs path, operation and reason')
        path = source_path(choice['path']); link = links.get(path)
        if path in seen or not link: raise ValueError('Repair must name a unique symlink from the inspection')
        seen.add(path)
        reason = choice['reason']
        if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 1000:
            raise ValueError('Explain why this exact source change is needed')
        operation = choice['operation']; contents = None
        if operation == 'materialize':
            if link['status'] != 'safe' or link.get('target_mode') not in ('100644', '100755'):
                raise ValueError('Only a resolved internal regular text file can replace a symlink')
            # Read original target bytes; the model cannot supply replacement code.
            contents = gh.file(source_path(link['resolved']), inspection['commit'])
        elif operation != 'remove':
            raise ValueError('Choose remove or materialize')
        out.append(dict(**choice, sha=link['sha'], target=link['target'], resolved=link.get('resolved', ''),
                        contents=contents, mode=link.get('target_mode') if operation == 'materialize' else '120000'))
    return out


def commit_repairs(gh, branch, expected, changes):
    if gh.head(branch) != expected:
        raise ValueError('Repository changed since review. Inspect and review the new version.')
    tree = gh.request('git/trees/' + expected + '?recursive=1')
    if tree.get('truncated'): raise ValueError('Cannot safely verify a truncated source tree; use a manual source review')
    fresh = dict(commit=expected, symlinks=inspect_links(gh, tree))
    choices = [{k: c[k] for k in ('path', 'operation', 'reason')} for c in changes]
    if prepare_repairs(gh, fresh, choices) != changes:
        raise ValueError('Source repair evidence changed; prepare a new review')
    parent = gh.request('git/commits/' + expected)
    entries = [dict(path=c['path'], mode=c['mode'], type='blob',
                    **({'sha': None} if c['operation'] == 'remove' else {'content': c['contents']})) for c in changes]
    result = gh.request('git/trees', dict(base_tree=parent['tree']['sha'], tree=entries))
    commit = gh.request('git/commits', dict(message='[Deploy Monitor] Apply reviewed symlink repairs', tree=result['sha'], parents=[expected]))
    gh.request('git/refs/heads/' + quote(branch, safe=''),
               dict(sha=commit['sha'], force=False), 'PATCH')
    return commit['sha']
