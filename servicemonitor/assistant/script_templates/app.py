"""Generated Gradio service. The original project is executed only by a job worker."""
import html
import hashlib
import json
import math
import os
from pathlib import Path
import secrets
import shutil
import signal
import subprocess
import threading
import time
from urllib.parse import unquote

import gradio as gr
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response
import uvicorn
import hub_notify

HERE = Path(__file__).resolve().parent
CONFIG = json.loads((HERE / 'setup.json').read_text())
SOURCE = Path(os.environ.get('TOOL_SOURCE', '/app')).resolve()
WORK = Path(os.environ.get('TOOL_WORK', '/work')).resolve()
WORK.mkdir(parents=True, exist_ok=True)
COOKIE = 'dm_tool_' + hashlib.sha256(json.dumps(CONFIG, sort_keys=True).encode()).hexdigest()[:16]
LOCK = threading.RLock()
SESSIONS = {}
DOWNLOADS = {}
ACTIVE = set()
TTL = CONFIG['retention_hours'] * 3600
MAX_LOG = 1024 * 1024
TOOLS = {t['id']: t for t in CONFIG['tools'] if t['enabled']}
SLOTS = threading.BoundedSemaphore(CONFIG['concurrency'])


def cookie_name(request):
    # Cookies are host-scoped, not port-scoped. Distinguish cloned tools on one host.
    return COOKIE + '_' + hashlib.sha256(request.headers.get('host', '').encode()).hexdigest()[:8]


def inside(path, parent):
    return path == parent or parent in path.parents


def cleanup():
    while True:
        now = time.time()
        with LOCK:
            for token, value in list(DOWNLOADS.items()):
                if value['expires'] < now: DOWNLOADS.pop(token, None)
            for sid, value in list(SESSIONS.items()):
                if value['at'] + TTL < now: SESSIONS.pop(sid, None)
            active = set(ACTIVE)
        for job in WORK.glob('job-*'):
            try:
                if job.name not in active and job.stat().st_mtime + TTL < now:
                    shutil.rmtree(job)
            except OSError: pass
        time.sleep(60)


def stop(process):
    try: os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError: pass
    process.wait()


def execute(values, sid, tool_id=None, hub_user=None):
    tool_id = tool_id or CONFIG['default_tool']
    tool = TOOLS.get(tool_id)
    if tool is None: return 'This tool is not available.', ''
    if len(values) != len(tool['inputs']): return 'The inputs do not match this tool.', ''
    with SLOTS:
        return execute_job(values, sid, tool, hub_user)


def execute_job(values, sid, tool, hub_user=None):
    job = WORK / ('job-' + secrets.token_hex(16))
    job.mkdir(mode=0o700)
    with LOCK: ACTIVE.add(job.name)
    process = None
    succeeded = False
    # Persist the verified owner with the job, never the Access token itself.
    (job / '.owner.json').write_text(json.dumps({'hub_user_id':hub_user,'tool_id':tool['id']}))
    try:
        mapped, args = {}, list(tool['args'])
        for field, value in zip(tool['inputs'], values):
            kind = field['kind']
            if value is None or value == '':
                if field['required']: raise ValueError('Provide ' + field['label'] + '.')
                value = field.get('default')
            if value is not None:
                if kind == 'file':
                    source = Path(str(value)).resolve()
                    with LOCK: allowed = str(source) in SESSIONS.get(sid, {}).get('uploads', set())
                    if not allowed or not source.is_file() or source.stat().st_size > 50 * 1024 * 1024:
                        raise ValueError('Upload this file in your current browser session (maximum 50 MB).')
                    dest = job / ('input-' + field['name'] + source.suffix)
                    shutil.copyfile(source, dest)
                    value = str(dest)
                elif kind in ('integer', 'number'):
                    if type(value) not in (int, float) or not math.isfinite(value): raise ValueError('Enter a valid number for ' + field['label'])
                    if kind == 'integer':
                        if value != int(value): raise ValueError('Enter a whole number for ' + field['label'])
                        value = int(value)
                elif kind == 'boolean':
                    if type(value) is not bool: raise ValueError('Invalid checkbox value.')
                else:
                    if not isinstance(value, str) or len(value) > 2000 or '\0' in value: raise ValueError('Invalid text input.')
                    if kind == 'choice' and value not in field['choices']: raise ValueError('Choose one of the available options.')
            mapped[field['name']] = value
            if tool['mode'] == 'command': args[field['argument']] = '' if value is None else str(value)
        for output in tool['outputs']:
            if tool['mode'] == 'command' and 'argument' in output:
                target = job / output['path']
                target.parent.mkdir(parents=True, exist_ok=True)
                args[output['argument']] = str(target)
        python = os.environ.get('TOOL_PYTHON', '/opt/tool/bin/python')
        if tool['mode'] == 'function':
            request = job / '.request.json'
            request.write_text(json.dumps(dict(entry=tool['entry'], function=tool['function'], values=mapped)))
            command = [python, str(HERE / 'worker.py'), str(request), str(job / '.result.json')]
        else:
            command = [python if tool['language'] == 'python' else 'bash', str(SOURCE / tool['entry']), *args]
        env = os.environ.copy()
        env.update(TOOL_OUTPUT_DIR=str(job), PYTHONUNBUFFERED='1', PYTHONPATH=str(SOURCE),
                   PATH=str(Path(python).parent) + os.pathsep + env.get('PATH', ''))
        with (job / '.execution.log').open('wb') as log:
            process = subprocess.Popen(command, cwd=job, env=env, stdin=subprocess.DEVNULL,
                                       stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
            started = time.monotonic()
            reason = ''
            while process.poll() is None:
                if time.monotonic() - started > tool['timeout']:
                    reason = 'The tool exceeded its time limit. Check for terminal input or increase the limit in Deployment settings.'
                    break
                if log.tell() > MAX_LOG or (job / '.execution.log').stat().st_size > MAX_LOG:
                    reason = 'The tool produced too much console output. Ask its author to write a report file instead.'
                    break
                time.sleep(.1)
            # Also terminate descendants after a successful parent exit.
            stop(process)
        output_text = (job / '.execution.log').read_bytes()[:MAX_LOG].decode('utf-8', errors='replace')
        if reason: return reason + '\n\n' + output_text, ''
        if process.returncode:
            return f'The tool failed (exit code {process.returncode}). Check the message below or share it with the author.\n\n' + output_text, ''
        result = None
        if tool['mode'] == 'function':
            result_path = job / '.result.json'
            if not result_path.is_file() or result_path.stat().st_size > MAX_LOG: raise ValueError('The function did not return a supported result. Ask the author to return JSON-compatible values or a file path.')
            result = json.loads(result_path.read_text())
            output_text += '\n' + (result if isinstance(result, str) else json.dumps(result, ensure_ascii=False, indent=2))
        links = []
        for output in tool['outputs']:
            if tool['mode'] == 'function':
                value = result.get(output['key']) if output.get('key') and isinstance(result, dict) else result
                if not isinstance(value, str): raise ValueError('The configured download must be a returned file path. Check the result key.')
                file = Path(value)
                if not file.is_absolute(): file = job / file
            else: file = job / output['path']
            file = file.resolve()
            if not inside(file, job) or not file.is_file() or file.name.startswith('.'):
                raise ValueError('The tool ran, but its download file was not created in the job folder. Check the output setting; ask the author to write to the current folder or TOOL_OUTPUT_DIR.')
            if file.stat().st_size > 50 * 1024 * 1024: raise ValueError('The report exceeds the 50 MB download limit.')
            token = secrets.token_urlsafe(32)
            with LOCK: DOWNLOADS[token] = dict(sid=sid, path=file, expires=time.time() + TTL)
            links.append(f'<a class="tool-download" href="/downloads/{token}" download>{html.escape(output["label"])}</a>')
        succeeded = True
        return tool['title'] + ' — Completed successfully.\n\n' + output_text, ''.join(links)
    except (ValueError, OSError, TypeError) as error:
        return str(error), ''
    finally:
        if process is not None: stop(process)
        with LOCK: ACTIVE.discard(job.name)
        if hub_user:
            # No raw task output or credentials are included. Delivery failure must
            # never change the execution result or readiness of this application.
            hub_notify.notify(job.name+':finished',[hub_user],
                tool['title']+(' completed' if succeeded else ' failed'),
                body='Return to the tool to review the result.',category='task',
                severity='success' if succeeded else 'error',tags=['completed' if succeeded else 'failed',tool['id'][:40]])


def run_tool(tool_id, request, values):
    sid = request.request.cookies.get(cookie_name(request.request), '') if request.request else ''
    with LOCK:
        if sid not in SESSIONS: raise gr.Error('Refresh this page before running the tool.')
        SESSIONS[sid]['at'] = time.time()
    access_token = request.request.headers.get('cf-access-jwt-assertion','') if request.request else ''
    hub_user = hub_notify.resolve_user(access_token)
    return execute(values, sid, tool_id, hub_user)


def callback(tool_id):
    # Bind a fixed server-side ID; browsers never supply a file/function/command.
    def run(request: gr.Request, *values):
        return run_tool(tool_id, request, values)
    return run


def create_app():
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware('http')
    async def boundary(request: Request, call_next):
        # Deployed services use ordinary published ports, including Docker NAT
        # and reverse proxies. The management platform alone has a LAN allowlist.
        # Session/file ownership remains enforced regardless of network origin.
        cookie = cookie_name(request)
        sid = request.cookies.get(cookie, '')
        with LOCK:
            known = sid in SESSIONS
            if not known:
                if len(SESSIONS) >= 4096: return JSONResponse({'error': 'Too many sessions; try again later'}, status_code=503)
                sid = secrets.token_urlsafe(32)
                SESSIONS[sid] = dict(at=time.time(), uploads=set())
        if request.method not in ('GET', 'HEAD') and not known:
            return JSONResponse({'error': 'Refresh this page first'}, status_code=403)
        if '/gradio_api/file=' in request.url.path:
            file = str(Path(unquote(request.url.path.split('/gradio_api/file=', 1)[1])).resolve())
            with LOCK: allowed = file in SESSIONS[sid]['uploads']
            if not allowed: return JSONResponse({'error': 'File unavailable in this session'}, status_code=404)
        response = await call_next(request)
        if request.url.path.endswith('/gradio_api/upload') and response.status_code == 200:
            data = b''.join([chunk async for chunk in response.body_iterator])
            try:
                paths = json.loads(data)
                with LOCK:
                    SESSIONS[sid]['uploads'].update(str(Path(p).resolve()) for p in paths if isinstance(p, str))
            except (ValueError, TypeError): pass
            response = Response(data, status_code=response.status_code, headers=dict(response.headers))
        if not known: response.set_cookie(cookie, sid, httponly=True, samesite='strict', secure=request.url.scheme == 'https', max_age=TTL)
        return response

    @app.get('/healthz')
    def health(): return {'ready': True, 'generator_version': CONFIG['generator_version']}

    @app.get('/downloads/{token}')
    def download(token: str, request: Request):
        with LOCK: item = DOWNLOADS.get(token)
        if not item or item['sid'] != request.cookies.get(cookie_name(request)) or item['expires'] < time.time() or not item['path'].is_file():
            return JSONResponse({'error': 'This download expired or belongs to another browser session.'}, status_code=404)
        return FileResponse(item['path'], filename=item['path'].name, media_type='application/octet-stream', headers={'Cache-Control': 'no-store'})

    with gr.Blocks(title=CONFIG['title'], analytics_enabled=False, delete_cache=(600, TTL)) as demo:
        gr.HTML('<div class="tool-brand"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01"/></svg>Deploy Monitor</div>'
                + '<h1 class="tool-title">' + html.escape(CONFIG['title']) + '</h1><p class="tool-description">'
                + html.escape(CONFIG['description']) + '</p>', elem_id='tool-header')
        selector = gr.Dropdown(label='Tool', choices=[(t['title'], t['id']) for t in TOOLS.values()],
                               value=CONFIG['default_tool'], visible=len(TOOLS) > 1, interactive=True)
        groups = []
        for tool in TOOLS.values():
            with gr.Column(visible=tool['id'] == CONFIG['default_tool']) as group:
                if len(TOOLS) > 1 or tool['title'] != CONFIG['title'] or tool['description'] != CONFIG['description']:
                    gr.HTML('<h2>' + html.escape(tool['title']) + '</h2><p class="tool-description">' + html.escape(tool['description']) + '</p>')
                fields = []
                for f in tool['inputs']:
                    opts = dict(label=f['label'] + (' *' if f['required'] else ''), value=f.get('default'))
                    if f['kind'] == 'file': component = gr.File(label=opts['label'], type='filepath', file_count='single')
                    elif f['kind'] == 'boolean': component = gr.Checkbox(**opts)
                    elif f['kind'] in ('number', 'integer'): component = gr.Number(**opts, precision=0 if f['kind'] == 'integer' else None)
                    elif f['kind'] == 'choice': component = gr.Dropdown(**opts, choices=f['choices'])
                    else: component = gr.Textbox(**opts)
                    fields.append(component)
                submit = gr.Button('Run', variant='primary')
                status = gr.Textbox(label='Execution result', lines=10, interactive=False)
                downloads = gr.HTML()
                submit.click(callback(tool['id']), inputs=fields, outputs=[status, downloads], concurrency_limit=CONFIG['concurrency'], concurrency_id='all-tools', api_visibility='private')
            groups.append(group)
        def select_tool(tool_id):
            if tool_id not in TOOLS: raise gr.Error('This tool is not available.')
            return [gr.Column(visible=id == tool_id) for id in TOOLS]
        selector.change(select_tool, inputs=[selector], outputs=groups, queue=False, api_visibility='private')
    demo.queue(max_size=20, default_concurrency_limit=CONFIG['concurrency'])
    return gr.mount_gradio_app(app, demo, path='/', theme=gr.themes.Base(font=['Arial', 'sans-serif']),
                               css=(HERE / 'style.css').read_text(), footer_links=[], run_history=False,
                               blocked_paths=[str(SOURCE)], max_file_size='50mb', show_error=False, ssr_mode=False)


if __name__ == '__main__':
    threading.Thread(target=cleanup, daemon=True).start()
    uvicorn.run(create_app(), host='0.0.0.0', port=7860, proxy_headers=False, log_level='warning')
