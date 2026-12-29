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
def json_request(path, port, body=None, headers=None):
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    request=urllib.request.Request(f'http://127.0.0.1:{port}{path}',data=None if body is None else json.dumps(body).encode(),headers={'content-type':'application/json',**(headers or {})})
    try:
        with opener.open(request,timeout=15) as response: return response.status,json.load(response)
    except urllib.error.HTTPError as error: return error.code,{}
def verify_container_directory(config, port, key):
    container=run(COMPOSE+['ps','-q','periphery'])
    details=json.loads(run(['docker','inspect',container]))[0]
    network_name,network=next(iter(details['NetworkSettings']['Networks'].items()))
    probe=['docker','run','--rm','-i','--pull','never','--read-only','--cap-drop','ALL',
           '--security-opt','no-new-privileges','--network',network_name,
           '--add-host','host.docker.internal:host-gateway','--entrypoint','curl',
           config['services']['periphery']['image'],'--noproxy','*','--silent',
           '--show-error','--max-time','10','--path-as-is','--write-out','\\n%{http_code}','--config','-']
    def request(path, method='GET', authenticated=True):
        settings='url = '+json.dumps(f'http://host.docker.internal:{port}{path}')+'\n'
        if authenticated:
            settings+='header = '+json.dumps('X-Api-Key: '+key['key'])+'\n'
            settings+='header = '+json.dumps('X-Api-Secret: '+key['secret'])+'\n'
        if method != 'GET':
            settings+='request = '+json.dumps(method)+'\n'
            settings+='header = "Content-Type: application/json"\ndata = "{}"\n'
        # Credentials travel over stdin, never Docker arguments, logs or files.
        result=subprocess.run(probe,input=settings,text=True,capture_output=True)
        if result.returncode:
            raise RuntimeError(f'Container directory probe failed (curl exit {result.returncode})')
        body,status=result.stdout.rsplit('\n',1)
        return int(status),body
    status,body=request('/api/deployments/links')
    expect('Docker bridge directory with admin API key',status,200)
    expect('Docker bridge receives directory JSON',isinstance(json.loads(body),list),True)
    expect('Docker directory rejects missing credentials',request('/api/deployments/links',authenticated=False)[0] in (401,403),True)
    expect('Directory rejects POST even with admin key',request('/api/deployments/links','POST')[0],403)
    # A normalized URI must still reach the fixed API upstream, never SPA fallback.
    status,body=request('/%61pi/deployments/links')
    expect('Encoded directory path stays on authenticated API',status,200)
    expect('Encoded directory path returns JSON',isinstance(json.loads(body),list),True)
    if not network['IPAddress'].startswith('10.255.'):
        expect('Docker admin key does not bypass UI IP restriction',request('/')[0],403)
        expect('Docker admin key does not bypass other API IP restrictions',request('/read/ListStacks','POST')[0],403)
        expect('Directory prefix does not expose other routes',request('/api/deployments/links/other')[0],403)

def verify_directory_auth(config, port):
    # Reuse the configured bootstrap login without printing credentials. If it has
    # been rotated or requires 2FA, leave those protections intact and report a skip.
    env=config['services']['core']['environment']
    username=env.get('KOMODO_INIT_ADMIN_USERNAME')
    password=env.get('KOMODO_INIT_ADMIN_PASSWORD')
    if not username or not password:
        print('SKIP: authenticated directory probe; no bootstrap login configured')
        return
    status,login=json_request('/auth/login/LoginLocalUser',port,{'username':username,'password':password})
    if status != 200 or login.get('type') != 'Jwt':
        print('SKIP: authenticated directory probe; bootstrap login unavailable or requires 2FA')
        return
    auth={'Authorization':login['data']['jwt']}
    status,user=json_request('/user',port,headers=auth)
    expect('Verification account authenticated',status,200)
    role = 'admin' if user.get('admin') else 'user'
    guide = D.parent / 'docs' / f'deploy-{role}-zh-TW.html'
    request = urllib.request.Request(f'http://127.0.0.1:{port}/user/guide', headers=auth)
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=15) as response:
        expect('Guide content type', response.headers.get_content_type(), 'text/html')
        expect('Guide is not cached', 'no-store' in response.headers.get('Cache-Control', ''), True)
        expect(f'Correct {role} guide served', response.read() == guide.read_bytes(), True)
    if not user.get('admin'):
        expect('Non-admin directory access denied',json_request('/api/deployments/links',port,headers=auth)[0],403)
        print('SKIP: admin directory probe; bootstrap account is no longer admin')
        return
    def check_directory(headers):
        status,items=json_request('/api/deployments/links',port,headers=headers)
        expect('Authenticated deployment directory',status,200)
        expect('Directory response is an array',isinstance(items,list),True)
        for item in items:
            expect('Directory exposes only basic fields',set(item),{'name','version','last_updated','link'})
            expect('Directory link preview is nonempty',isinstance(item['link'],list) and bool(item['link']),True)
        print(f'PASS: Directory returned {len(items)} deployments')
    check_directory(auth)
    from verify_portal import verify_portal
    verify_portal(config, port, auth, json_request, expect)
    from verify_automation import verify_automation
    verify_automation(port, auth, json_request, expect)
    # A short-lived test key proves service-to-service auth and is always revoked.
    status,key=json_request('/auth/manage/CreateApiKey',port,{'name':'cicd-directory-'+str(time.time_ns()),'expires':int(time.time()*1000)+300000},auth)
    expect('Temporary integration key created',status,200)
    try:
        check_directory({'X-Api-Key':key['key'],'X-Api-Secret':key['secret']})
        verify_container_directory(config,port,key)
        expect('Invalid API secret rejected',json_request('/api/deployments/links',port,headers={'X-Api-Key':key['key'],'X-Api-Secret':'invalid-test-secret'})[0] in (401,403),True)
    finally:
        expect('Temporary integration key revoked',json_request('/auth/manage/DeleteApiKey',port,{'key':key['key']},auth)[0],200)
sys.stdout.reconfigure(line_buffering=True)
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
    expect('Guide tab entry',http('/help',port),200)
    expect('Guide requires authentication',http('/user/guide',port) in (401,403),True)
    status,spec=json_request('/docs/openapi.json',port)
    expect('Local OpenAPI JSON',status,200)
    expect('Deployment directory documented','/api/deployments/links' in spec['paths'],True)
    expect('Legacy and signup docs excluded',any('Swarm' in path or 'SignUp' in path or path.endswith('/CreateBuild') for path in spec['paths']),False)
    for target_port in (port,core_port):
        expect('Direct public signup blocked',json_request('/auth/login/SignUpLocalUser',target_port,{})[0],403)
        expect('Tagged public signup blocked',json_request('/auth/login',target_port,{'type':'SignUpLocalUser','params':{}})[0],403)
        expect('Deployment directory requires authentication',http('/api/deployments/links',target_port) in (401,403),True)
    status,options=json_request('/auth/login/GetLoginOptions',port,{})
    expect('Login options available',status,200)
    expect('Sign up hidden by login options',options.get('registration_disabled'),True)
    verify_directory_auth(config,port)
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
except Exception as error:
    print(f'FAIL [{type(error).__name__}]: {error or "No error details were provided"}',file=sys.stderr)
    sys.exit(1)
