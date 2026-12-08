"""Deterministic script-to-web preparation. Never imports or runs repository code."""
import ast
import copy
import hashlib
import json
import re
import shlex
from pathlib import Path, PurePosixPath

ROOT = '.deploy-monitor/script'
SETUP = ROOT + '/setup.json'
COMPOSE = ROOT + '/compose.yaml'
VERSION = 4
GRADIO_VERSION = '6.33.0'
TEMPLATES = Path(__file__).with_name('script_templates')
AUTHOR_HELP = ('Please provide one working command or function name, a sample input, the expected result, '
               'and the required packages. Use arguments instead of terminal input; accept uploaded file paths '
               'instead of paths on your own computer. The tool will run in a Linux container.')

# One contract for manual setup and model tools; defaults belong to the generator.
LEGACY_SCHEMA = {
    'type': 'object', 'additionalProperties': False,
    'properties': {
        'title': {'type': 'string'}, 'description': {'type': 'string'},
        'language': {'type': 'string', 'enum': ['python', 'bash']},
        'mode': {'type': 'string', 'enum': ['command', 'function']},
        'entry': {'type': 'string'}, 'function': {'type': 'string'},
        'args': {'type': 'array', 'items': {'type': 'string'}},
        'inputs': {'type': 'array', 'items': {
            'type': 'object', 'additionalProperties': False,
            'properties': {
                'name': {'type': 'string'}, 'label': {'type': 'string'},
                'kind': {'type': 'string', 'enum': ['text', 'number', 'integer', 'choice', 'boolean', 'file']},
                'default': {}, 'choices': {'type': 'array', 'items': {'type': 'string'}},
                'required': {'type': 'boolean'}, 'argument': {'type': 'integer'},
            }, 'required': ['name', 'label', 'kind'],
        }},
        'outputs': {'type': 'array', 'items': {
            'type': 'object', 'additionalProperties': False,
            'properties': {'label': {'type': 'string'}, 'path': {'type': 'string'},
                           'argument': {'type': 'integer'}, 'key': {'type': 'string'}},
            'required': ['label'],
        }},
        'requirements': {'type': 'string'}, 'no_dependencies': {'type': 'boolean'},
        'system_packages': {'type': 'array', 'items': {'type': 'string'}},
        'port': {'type': 'integer'}, 'timeout': {'type': 'integer'},
        'retention_hours': {'type': 'integer'}, 'concurrency': {'type': 'integer'},
    },
    'required': ['title', 'language', 'mode', 'entry'],
}


TOOL_KEYS = ('title', 'description', 'language', 'mode', 'entry', 'function', 'args', 'inputs', 'outputs', 'timeout')
SHARED_KEYS = ('title', 'description', 'requirements', 'no_dependencies', 'system_packages', 'port', 'concurrency', 'retention_hours')
TOOL_SCHEMA = {
    'type': 'object', 'additionalProperties': False,
    'properties': {**{k: LEGACY_SCHEMA['properties'][k] for k in TOOL_KEYS},
                   'id': {'type': 'string'}, 'enabled': {'type': 'boolean'}},
    'required': ['id', 'title', 'language', 'mode', 'entry'],
}
SCRIPT_SCHEMA = {
    'type': 'object', 'additionalProperties': False,
    'properties': {**{k: LEGACY_SCHEMA['properties'][k] for k in SHARED_KEYS},
                   'tools': {'type': 'array', 'items': TOOL_SCHEMA, 'minItems': 1, 'maxItems': 12},
                   'default_tool': {'type': 'string'}},
    'required': ['title', 'tools', 'default_tool'],
}


TOOL_SCHEMA['properties']['entry']['description'] = 'Exact repository-relative .py or .sh file from the confirmed selection, e.g. text_report.py. Never append :function or a command.'
TOOL_SCHEMA['properties']['function']['description'] = 'Exact confirmed function name for mode=function. Empty or omitted for commands.'
TOOL_SCHEMA['properties']['args']['description'] = 'Command arguments only, excluding python/bash and the entry filename. Input/output mappings use zero-based positions in this array. Empty for functions.'
TOOL_SCHEMA['properties']['inputs']['items']['properties']['argument']['description'] = 'For command mode only: zero-based position in args to replace with this input.'
TOOL_SCHEMA['properties']['outputs']['description'] = 'Only file downloads, not JSON/text fields. For command mode each output MUST include path (job-relative filename); argument optionally maps its zero-based args position. For function mode use key for the returned file-path field, omit path and argument. Simple return values are displayed automatically.'
SCRIPT_SCHEMA['properties']['requirements']['description'] = 'One repository-relative pip requirements .txt file shared by all tools, or empty plus no_dependencies=true if none are needed.'


def tool_identity(tool):
    return tuple(tool.get(k, '') for k in ('id', 'language', 'mode', 'entry', 'function'))


def validate(config):
    """Normalize legacy single-tool settings without changing running containers."""
    if not isinstance(config, dict): raise ValueError('Script settings must be an object.')
    if 'tools' not in config:
        old = validate_single(config)
        config = {**{k: old[k] for k in SHARED_KEYS if k in old},
                  **{k: old[k] for k in ('source_ignore', 'source_commit') if k in old},
                  'tools': [{**{k: old[k] for k in TOOL_KEYS}, 'id': 'main', 'enabled': True}],
                  'default_tool': 'main'}
    unknown = set(config) - set(SCRIPT_SCHEMA['properties']) - {'schema_version', 'generator_version', 'source_commit', 'source_ignore'}
    if unknown: raise ValueError('Unknown script setting: ' + ', '.join(sorted(unknown)))
    tools = config.get('tools')
    if not isinstance(tools, list) or not 1 <= len(tools) <= 12:
        raise ValueError('Add between 1 and 12 tools to this website.')
    normalized, ids, titles = [], set(), set()
    shared = {k: v for k, v in config.items() if k not in ('tools', 'default_tool')}
    for tool in tools:
        if not isinstance(tool, dict) or set(tool) - set(TOOL_SCHEMA['properties']) or any(k not in tool for k in TOOL_SCHEMA['required']): raise ValueError('Invalid tool settings.')
        id = tool.get('id', '')
        if not isinstance(id, str) or not re.fullmatch(r'[a-z][a-z0-9_-]{0,47}', id) or id in ids:
            raise ValueError('Tool IDs must be unique lowercase identifiers.')
        if type(tool.get('enabled', True)) is not bool: raise ValueError('Invalid tool enabled setting.')
        try:
            single = validate_single({**shared, **{k: v for k, v in tool.items() if k in TOOL_KEYS}})
        except ValueError as error:
            raise ValueError(f'Tool {id}: {error}') from None
        title = single['title'].strip().casefold()
        if title in titles: raise ValueError('Give each tool a different display name.')
        ids.add(id); titles.add(title)
        normalized.append({**{k: single[k] for k in TOOL_KEYS}, 'id': id, 'enabled': tool.get('enabled', True)})
    enabled = [t['id'] for t in normalized if t['enabled']]
    if not enabled: raise ValueError('Enable at least one tool.')
    if config.get('default_tool') not in enabled: raise ValueError('Choose an enabled tool as the website default.')
    # Validate website fields independently of per-tool titles and time limits.
    website = validate_single({**shared, **{k: normalized[0][k] for k in TOOL_KEYS if k not in ('title', 'description')}})
    c = {k: website[k] for k in (*SHARED_KEYS, 'source_ignore', 'schema_version', 'generator_version') if k in website}
    if 'source_commit' in config: c['source_commit'] = config['source_commit']
    c.update(tools=normalized, default_tool=config['default_tool'])
    # The generated Compose label also contains the settings; keep within managed-file limits.
    if len(json.dumps(c, ensure_ascii=False, indent=2, sort_keys=True).encode()) > 20000: raise ValueError('Tool settings are too large. Split these tools into separate Deployments.')
    return c


def path(value, label='Repository file'):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_./-]{1,240}', value):
        raise ValueError(label + ': provide a repository-relative path using letters, numbers, _, -, / and . only (no spaces).')
    if value.startswith(('/', '-')) or any(p in ('', '.', '..', '.git') for p in value.split('/')):
        raise ValueError('The file must stay inside this repository.')
    return value


def number(value, low, high, label):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f'{label} must be a whole number between {low} and {high}.')
    return value


def parse_command(command):
    if not isinstance(command, str) or len(command) > 4000:
        raise ValueError('Paste one working Python or Bash command.')
    # Explicitly reject shell grammar, including expansions inside quoted arguments.
    if any(c in command for c in ('\n', '\r', '\0', ';', '|', '&', '<', '>', '`', '$')):
        raise ValueError('Paste a single command without pipes, redirects, variables or &&. Ask the author to put these steps in a script.')
    try:
        parts = shlex.split(command)
    except ValueError:
        raise ValueError('The command has an unfinished quote. Paste the complete command.') from None
    if len(parts) < 2 or parts[0] not in ('python', 'python3', 'bash'):
        raise ValueError('Start with python, python3 or bash, followed by the script path. Example: python tools/report.py sample.csv')
    entry = path(parts[1].removeprefix('./'))
    language = 'bash' if parts[0] == 'bash' else 'python'
    if not entry.endswith('.sh' if language == 'bash' else '.py'):
        raise ValueError('Choose a .py file for Python or a .sh file for Bash.')
    return dict(language=language, mode='command', entry=entry, function='', args=parts[2:])


def analyze(entry, contents):
    """Evidence only. A partial scan must never become a claim of compatibility."""
    path(entry)
    language = 'bash' if entry.endswith('.sh') else 'python'
    result = dict(entry=entry, language=language, functions=[], arguments=[], blockers=[], warnings=[], entry_evidence=[])
    if re.search(r'(?:[A-Za-z]:\\|/home/[^/]+/|/Users/[^/]+/)', contents):
        result['warnings'].append('A computer-specific path was found. Confirm the tool accepts uploaded files or repository-relative paths.')
    if language == 'bash':
        if re.search(r'(?m)^\s*(?:read\s|select\s)', contents):
            result['blockers'].append('This script reads terminal input. Ask its author to accept command-line arguments instead.')
        result['entry_evidence'].append('Bash script: confirm a documented working command with its author.')
        result['warnings'].append('Bash arguments cannot be inferred reliably. Paste a working command and confirm what each value means.')
        return result
    try:
        tree = ast.parse(contents)
    except SyntaxError as error:
        result['blockers'].append(f'Python syntax could not be read at line {error.lineno}. Ask the author to check this file.')
        return result
    if any(isinstance(n, ast.If) and isinstance(n.test, ast.Compare) and
           isinstance(n.test.left, ast.Name) and n.test.left.id == '__name__' and
           any(isinstance(v, ast.Constant) and v.value == '__main__' for v in n.test.comparators) for n in tree.body):
        result['entry_evidence'].append('Contains a Python __main__ entry guard; confirm the working command.')
    result['warnings'].append('Callable functions may be internal helpers. Only expose an entry that completes a whole task; a supported signature does not prove it is the main entry.')
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == 'input':
            result['blockers'].append(f'Line {node.lineno} uses input(). Ask the author to accept function or command-line arguments.')
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or '']
            if any(n.split('.')[0] in ('win32com', 'win32api', 'pyautogui', 'tkinter') for n in names):
                result['blockers'].append('Desktop/Windows automation was found. This Linux web wrapper requires a non-interactive tool.')
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == 'add_argument':
            try:
                flags = [ast.literal_eval(a) for a in node.args]
                options = {k.arg: ast.literal_eval(k.value) for k in node.keywords if k.arg in ('help', 'default', 'required', 'choices', 'action')}
                if flags and all(isinstance(f, str) for f in flags):
                    result['arguments'].append(dict(flags=flags, **options))
            except (ValueError, TypeError):
                result['warnings'].append('Some command arguments are dynamic. Use a working command to set up this tool.')
    for node in tree.body:
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or node.name.startswith('_'):
            continue
        supported = not (node.decorator_list or node.args.vararg or node.args.kwarg or node.args.posonlyargs or isinstance(node, ast.AsyncFunctionDef))
        params = []
        positional = node.args.args
        defaults = [None] * (len(positional) - len(node.args.defaults)) + list(node.args.defaults)
        for arg, default in zip(positional + node.args.kwonlyargs, defaults + node.args.kw_defaults):
            annotation = arg.annotation.id if isinstance(arg.annotation, ast.Name) else ''
            kind = {'int': 'integer', 'float': 'number', 'bool': 'boolean'}.get(annotation, 'text')
            value = None
            if default is not None:
                try:
                    value = ast.literal_eval(default)
                    if value is not None and type(value) not in (str, int, float, bool): supported = False
                except (ValueError, TypeError): supported = False
            if arg.annotation is not None and annotation not in ('str', 'int', 'float', 'bool'):
                supported = False
            params.append(dict(name=arg.arg, label=arg.arg.replace('_', ' ').capitalize(), kind=kind,
                               required=default is None, default=value))
        result['functions'].append(dict(name=node.name, line=node.lineno, description=(ast.get_docstring(node) or '')[:500],
                                        supported=supported, inputs=params))
    result['blockers'] = list(dict.fromkeys(result['blockers']))
    return result


def validate_single(config):
    if not isinstance(config, dict): raise ValueError('Script settings must be an object.')
    unknown = set(config) - set(LEGACY_SCHEMA['properties']) - {'schema_version', 'generator_version', 'source_commit', 'source_ignore'}
    if unknown: raise ValueError('Unknown script setting: ' + ', '.join(sorted(unknown)))
    c = copy.deepcopy(config)
    c['schema_version'] = VERSION
    c['generator_version'] = VERSION
    c.setdefault('source_ignore', '')
    c.setdefault('no_dependencies', False)
    if type(c['no_dependencies']) is not bool: raise ValueError('Invalid no-extra-packages setting.')
    if not isinstance(c['source_ignore'], str) or len(c['source_ignore']) > 12000 or '\0' in c['source_ignore']:
        raise ValueError('The repository .dockerignore is too large or invalid for managed script setup.')
    for key, default in [('description', ''), ('function', ''), ('requirements', ''), ('args', []), ('inputs', []), ('outputs', []), ('system_packages', [])]:
        c.setdefault(key, default)
    for key, limit in [('title', 100), ('description', 1000), ('function', 100)]:
        if not isinstance(c.get(key), str) or len(c[key]) > limit or '\0' in c[key]: raise ValueError('Invalid ' + key)
    if not c['title'].strip(): raise ValueError('Give this tool a name.')
    if c.get('language') not in ('python', 'bash') or c.get('mode') not in ('command', 'function'):
        raise ValueError('Choose a Python function, Python command or Bash command.')
    path(c.get('entry'), 'entry')
    if c['entry'].startswith(ROOT + '/') or not c['entry'].endswith('.py' if c['language'] == 'python' else '.sh'):
        raise ValueError('Choose an original .py or .sh script in this repository.')
    if c['mode'] == 'function':
        if c['language'] != 'python' or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*', c['function']):
            raise ValueError('Choose a named Python function.')
        if not all(part.isidentifier() for part in c['entry'][:-3].split('/')):
            raise ValueError('Function module folders and filenames must be valid Python identifiers.')
    for key, lo, hi, default in [('port', 1024, 65535, 7860), ('timeout', 1, 3600, 300), ('concurrency', 1, 4, 1), ('retention_hours', 1, 168, 24)]:
        c[key] = number(c.get(key, default), lo, hi, key)
    for key, limit in [('args', 80), ('inputs', 16), ('outputs', 8), ('system_packages', 20)]:
        if not isinstance(c[key], list) or len(c[key]) > limit: raise ValueError('Too many or invalid ' + key)
    if any(not isinstance(a, str) or len(a) > 2000 or '\0' in a for a in c['args']): raise ValueError('Invalid command argument.')
    if c['mode'] == 'function' and c['args']: raise ValueError('Function calls do not use command arguments.')
    indexes, names = set(), set()
    for f in c['inputs']:
        if not isinstance(f, dict) or set(f) - set(LEGACY_SCHEMA['properties']['inputs']['items']['properties']): raise ValueError('Invalid input field.')
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,63}', f.get('name', '')) or f['name'] in names: raise ValueError('Input names must be unique identifiers.')
        names.add(f['name'])
        if f.get('kind') not in ('text', 'number', 'integer', 'boolean', 'choice', 'file'): raise ValueError('Unsupported input type.')
        if not isinstance(f.get('label'), str) or not 1 <= len(f['label']) <= 100: raise ValueError('Give every input a short label.')
        f.setdefault('required', True)
        if type(f['required']) is not bool: raise ValueError('Invalid required setting.')
        f.setdefault('choices', [])
        if not isinstance(f['choices'], list) or len(f['choices']) > 50 or any(not isinstance(v, str) or len(v) > 200 for v in f['choices']): raise ValueError('Invalid choices.')
        if f['kind'] == 'choice' and not f['choices']: raise ValueError('Add at least one allowed choice.')
        value = f.get('default')
        if value is not None:
            if f['kind'] in ('text', 'choice') and (not isinstance(value, str) or len(value) > 2000): raise ValueError('Text defaults must be text.')
            if f['kind'] == 'boolean' and type(value) is not bool: raise ValueError('Checkbox defaults must be true or false.')
            if f['kind'] in ('integer', 'number') and (type(value) not in (int, float) or (f['kind'] == 'integer' and type(value) is not int)): raise ValueError('Number defaults must be numeric.')
            if f['kind'] == 'file': raise ValueError('Uploaded files cannot have a default computer path.')
            if f['kind'] == 'choice' and value not in f['choices']: raise ValueError('The default must be one of the choices.')
        if c['mode'] == 'command':
            index = number(f.get('argument'), 0, len(c['args']) - 1, 'Argument position')
            if index in indexes: raise ValueError('Each argument may have only one input or output mapping.')
            indexes.add(index)
            if f['kind'] == 'boolean': raise ValueError('For commands use a text/choice value; checkbox flag insertion is not supported.')
    for o in c['outputs']:
        if not isinstance(o, dict) or set(o) - {'label', 'path', 'argument', 'key'}: raise ValueError('Invalid output setting.')
        if not isinstance(o.get('label'), str) or not 1 <= len(o['label']) <= 100: raise ValueError('Give every download a short label.')
        if c['mode'] == 'command':
            path(o.get('path'), 'outputs[].path (required for command downloads, e.g. summary.json)')
            if 'argument' in o:
                index = number(o['argument'], 0, len(c['args']) - 1, 'Output argument')
                if index in indexes: raise ValueError('Each argument may have only one input or output mapping.')
                indexes.add(index)
        else:
            if 'argument' in o or 'path' in o: raise ValueError('Function downloads use a return key, not a command path.')
            if not isinstance(o.get('key', ''), str) or len(o.get('key', '')) > 100: raise ValueError('Choose a result key, or leave blank for a returned file path.')
    if c['requirements']:
        path(c['requirements'], 'requirements')
        if not c['requirements'].endswith('.txt'): raise ValueError('Choose a pip requirements .txt file. Other dependency formats require an author-provided requirements file for this version.')
    elif c.get('no_dependencies') is not True:
        raise ValueError('Choose a requirements file, or confirm that no extra Python packages are needed. Ask the author if unsure.')
    if any(not isinstance(p, str) or not re.fullmatch(r'[a-z][a-z0-9+.-]{0,60}', p) for p in c['system_packages']):
        raise ValueError('Use Debian package names such as jq or curl, without commands or options.')
    if len(json.dumps(c).encode()) > 24000: raise ValueError('Script settings are too large.')
    return c


def generate(config, source_commit=''):
    c = validate(config)
    c['source_commit'] = source_commit
    setup = json.dumps(c, ensure_ascii=False, indent=2, sort_keys=True)
    digest = hashlib.sha256(setup.encode()).hexdigest()
    files = [{'path': SETUP, 'contents': setup}]
    for name in ('app.py', 'worker.py', 'style.css', 'hub_notify.py'):
        files.append({'path': ROOT + '/' + name, 'contents': (TEMPLATES / name).read_text()})
    packages = sorted(set(['bash', 'ca-certificates'] + c['system_packages']))
    dockerfile = f'''FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends {' '.join(packages)} && rm -rf /var/lib/apt/lists/*
RUN python -m venv /opt/web && /opt/web/bin/pip install --no-cache-dir gradio=={GRADIO_VERSION}
RUN python -m venv /opt/tool
WORKDIR /app
COPY . /app
'''
    if c['requirements']:
        dockerfile += 'RUN /opt/tool/bin/pip install --no-cache-dir -r ' + json.dumps('/app/' + c['requirements']) + '\n'
    dockerfile += f'''RUN useradd --uid 10001 --create-home tool && mkdir -p /work && chown tool:tool /work
USER tool
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 GRADIO_ANALYTICS_ENABLED=False GRADIO_TEMP_DIR=/work/gradio TOOL_PYTHON=/opt/tool/bin/python
EXPOSE 7860
HEALTHCHECK --interval=30s --timeout=3s CMD /opt/web/bin/python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:7860/healthz',timeout=2)"
CMD ["/opt/web/bin/python", "/app/{ROOT}/app.py"]
'''
    files.append({'path': ROOT + '/Dockerfile', 'contents': dockerfile})
    # A Dockerfile-specific ignore supersedes the root file, so include its rules.
    files.append({'path': ROOT + '/Dockerfile.dockerignore', 'contents': c['source_ignore'].rstrip() + '\n!/.deploy-monitor/\n!/.deploy-monitor/script/\n!/.deploy-monitor/script/**\n.git\n**/.env\n**/.env.*\n!**/.env.example\n**/__pycache__\n**/.venv\n**/venv\nnode_modules\n'})
    compose = {'services': {'tool': {
        'build': {'context': '../..', 'dockerfile': ROOT + '/Dockerfile'},
        'ports': [f'127.0.0.1:{c["port"]}:7860'], 'restart': 'unless-stopped', 'init': True,
        'read_only': True, 'tmpfs': ['/tmp:size=128m', '/work:uid=10001,gid=10001,size=512m'],
        'cap_drop': ['ALL'], 'security_opt': ['no-new-privileges:true'], 'pids_limit': 128,
        'mem_limit': '1g', 'cpus': 1,
        'labels': {'deploy-monitor.script.generator': str(VERSION), 'deploy-monitor.script.sha256': digest,
                   'deploy-monitor.script.setup': json.dumps(c, ensure_ascii=False, sort_keys=True)},
    }}}
    # JSON is valid YAML and avoids injection/interpolation in generated fields.
    contents = json.dumps(compose, ensure_ascii=False, indent=2).replace('$', '$$')
    compose = json.loads(contents)
    # This one trusted placeholder is intentionally interpolated by Compose;
    # all user-generated strings above stay literal. An absent token is optional.
    compose['services']['tool']['environment'] = {'SERVICE_HUB_NOTIFY_TOKEN': '${SERVICE_HUB_NOTIFY_TOKEN:-}'}
    files.append({'path': COMPOSE, 'contents': json.dumps(compose, ensure_ascii=False, indent=2)})
    return dict(config=c, files=files, compose_path=COMPOSE, fingerprint=digest)


def validate_bundle(files):
    """Reserved script paths must exactly match a supported generator output."""
    reserved = [f for f in files if f.get('path', '').startswith(ROOT + '/')]
    if not reserved: return False
    setup = next((f for f in reserved if f['path'] == SETUP), None)
    if not setup: raise ValueError('Prepare script files with the Script Web App generator.')
    config = json.loads(setup['contents'])
    expected = generate(config, config.get('source_commit', ''))['files']
    if {f['path']: f['contents'] for f in reserved} != {f['path']: f['contents'] for f in expected}:
        raise ValueError('Generated script files changed. Update the tool settings and regenerate the complete bundle.')
    return True
