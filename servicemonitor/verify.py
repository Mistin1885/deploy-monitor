#!/usr/bin/env python3
"""Check running deployment and ingress; use temporary containers for network probes."""
from pathlib import Path
import json, subprocess, sys, time, urllib.request, urllib.error
D=Path(__file__).resolve().parent
COMPOSE=['docker','compose','--project-name','servicemonitor-komodo','--project-directory',str(D),'--env-file',str(D/'.env'),'-f',str(D/'compose.yaml')]
def run(args):
    try: return subprocess.check_output(args,text=True).strip()
    except subprocess.CalledProcessError as error:
        if 'curl' in args: raise RuntimeError('Ingress probe could not execute: '+(error.output or str(error))[:1200]) from error
        raise
def expect(label, actual, expected):
    if actual != expected: raise RuntimeError(f'{label}: expected {expected}, got {actual}')
    print(f'PASS: {label} ({actual})')
def http(path,port):
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f'http://127.0.0.1:{port}{path}',timeout=10) as response: return response.status
    except urllib.error.HTTPError as e: return e.code
try:
    config=json.loads(run(COMPOSE+['config','--format','json']))
    port=int(config['services']['gateway']['environment']['BU18_PORT'])
    core_port=int(config['services']['gateway']['environment']['BU18_CORE_PORT'])
    # Compose can finish before Core has connected to Mongo and opened its socket.
    deadline=time.monotonic()+60
    while True:
        try:
            if http('/',port)==200: break
        except (OSError, urllib.error.URLError):
            pass
        if time.monotonic()>=deadline: raise RuntimeError('UI did not become ready within 60 seconds; check Core and gateway logs')
        print('Waiting for Core and gateway to become ready...',flush=True)
        time.sleep(2)
    expect('Local UI',http('/',port),200)
    expect('Local API reference',http('/docs',port),200)
    if http('/ai/status',port) not in (401,403): raise RuntimeError('Assistant must reject unauthenticated requests')
    print('PASS: Assistant requires authentication')
    expect('Webhook blocked at gateway',http('/listener/github/stack/test/deploy',port),404)
    expect('Webhook blocked at Core',http('/listener/github/stack/test/deploy',core_port),404)
    for service in ['core','periphery','gateway','assistant']:
        container=run(COMPOSE+['ps','-q',service])
        if not container: raise RuntimeError(f'{service} is not running')
        details=json.loads(run(['docker','inspect',container]))[0]
        expect(f'{service} running', details['State']['Running'],True)
        if service == 'assistant':
            run(COMPOSE+['exec','-T','assistant','python','-c',"import urllib.request; assert urllib.request.urlopen('http://127.0.0.1:9130/health',timeout=3).status==200"])
            print('PASS: Assistant health')
        if service != 'gateway':
            # Container config retains the labels copied from its built image,
            # even if Docker has garbage-collected the old image manifest.
            labels=details['Config'].get('Labels',{})
            expect(f'{service} source',labels.get('org.opencontainers.image.source'),'https://github.com/Mistin1885/deploy-monitor')
            print(f'INFO: {service} image revision: {labels.get("org.opencontainers.image.revision")}')
        if service == 'periphery':
            network_name,network=next(iter(details['NetworkSettings']['Networks'].items()))
            if network['IPAddress'].startswith('10.255.'):
                print('SKIP: denied-peer test; Docker network is inside the allowed range. Test from an unallowed host separately.')
            else:
                url=f'http://{network["Gateway"]}:{port}/'
                probe=['docker','run','--rm','--pull','never','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--network',network_name,'--entrypoint','curl',config['services']['periphery']['image']]
                code=run(probe+['--noproxy','*','--silent','--max-time','10','--output','/dev/null','--write-out','%{http_code}',url])
                expect('Peer outside allowlist',code,'403')
                code=run(probe+['--noproxy','*','--silent','--max-time','10','--output','/dev/null','--write-out','%{http_code}','-H','X-Forwarded-For: 127.0.0.1','-H','CF-Connecting-IP: 10.255.1.1',url])
                expect('Spoofed forwarding headers rejected',code,'403')
    print('LAN follow-up: open http://<host-10.255-address>:'+str(port)+' from a second allowed machine. This script cannot verify that remote network path.')
except Exception as e:
    print('FAIL:',e,file=sys.stderr); sys.exit(1)
