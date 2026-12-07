#!/usr/bin/env python3
"""Read-only, secret-free inventory for a reviewed same-host network migration."""
import argparse
import datetime
import hashlib
import json
from pathlib import Path
import subprocess
import urllib.request
from cicd import COMPOSE, write_json


def command(args):
    result = subprocess.run(args, text=True, capture_output=True, timeout=30)
    if result.returncode:
        raise RuntimeError(f'Inventory command failed: {args[0]} {args[1]} (exit {result.returncode})')
    return result.stdout


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def api_client():
    config = json.loads(command(COMPOSE + ['config', '--format', 'json']))
    env = config['services']['core']['environment']
    port = config['services']['gateway']['environment']['BU18_PORT']
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    def request(path, body=None, token=None):
        req = urllib.request.Request(f'http://127.0.0.1:{port}{path}',
            data=None if body is None else json.dumps(body).encode(),
            headers={'Content-Type': 'application/json', **({'Authorization': token} if token else {})})
        with opener.open(req, timeout=30) as response:
            return json.load(response)
    login = request('/auth/login/LoginLocalUser', {'username':env['KOMODO_INIT_ADMIN_USERNAME'], 'password':env['KOMODO_INIT_ADMIN_PASSWORD']})
    if login.get('type') != 'Jwt':
        raise RuntimeError('Inventory requires an existing administrator login')
    token = login['data']['jwt']
    if not request('/user', token=token).get('admin'):
        raise RuntimeError('Inventory account is not an administrator')
    return lambda path, body=None: request(path, body, token)


def collect():
    ids = command(['docker', 'ps', '-aq']).split()
    containers = json.loads(command(['docker', 'inspect', *ids])) if ids else []
    rows = []
    for c in containers:
        labels = c['Config'].get('Labels') or {}
        bindings = c['HostConfig'].get('PortBindings') or {}
        ports = [{'target': target, 'host_ip': b['HostIp'], 'host_port': b['HostPort']}
                 for target, values in bindings.items() for b in values or []]
        mounts = [{'type':m['Type'], 'source':m.get('Name') or m['Source'], 'target':m['Destination'], 'rw':m['RW']} for m in c.get('Mounts', [])]
        rows.append({'id':c['Id'], 'name':c['Name'].lstrip('/'), 'state':c['State']['Status'],
            'image_id':c['Image'], 'image':c['Config']['Image'], 'network_mode':c['HostConfig']['NetworkMode'],
            'networks':list(c['NetworkSettings']['Networks']), 'ports':ports, 'mounts':mounts,
            'project':labels.get('com.docker.compose.project'), 'service':labels.get('com.docker.compose.service'),
            'compose_files':labels.get('com.docker.compose.project.config_files'),
            'working_dir':labels.get('com.docker.compose.project.working_dir'),
            'platform':labels.get('com.docker.compose.project')=='servicemonitor-komodo',
            'privileged':c['HostConfig'].get('Privileged'), 'cap_add':c['HostConfig'].get('CapAdd'),
            'config_fingerprint':digest({'config':c['Config'],'host':c['HostConfig'],'mounts':mounts}),
            'exposed':c['HostConfig']['NetworkMode']=='host' or any(p['host_ip'] not in ('127.0.0.1','::1') for p in ports),
            'reserved_ports':[p for p in ports if p['host_port'].isdigit() and 9000<=int(p['host_port'])<=9100]})
    api=api_client()
    stacks=api('/read/ListFullStacks', {'limit':0})
    items=[]
    for stack in stacks:
        cfg=stack['config']; id=stack.get('id') or stack['_id']['$oid']
        items.append({'id':id,'name':stack['name'],'config_fingerprint':digest(cfg),
            'server_id':cfg['server_id'],'project_name':cfg.get('project_name'), 'gateway_only':cfg.get('gateway_only',False),
            'file_contents':cfg.get('file_contents','') if not cfg.get('repo') else '',
            'repo':cfg.get('repo'),'file_paths':cfg.get('file_paths'), 'run_directory':cfg.get('run_directory'),
            'files_on_host':cfg.get('files_on_host'), 'run_build':cfg.get('run_build'),
            'deployed_release':stack.get('info',{}).get('deployed_release')})
        # Compose source may contain secrets; only report its hash, never raw text.
        items[-1]['compose_fingerprint']=digest(items[-1].pop('file_contents'))
    return {'created_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),
            'docker_version':command(['docker','version','--format','{{.Server.Version}}']).strip(),
            'containers':rows, 'deployments':items}

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args();report=collect();write_json(args.output,report)
    print(f"Network inventory: {len(report['containers'])} containers, {len(report['deployments'])} deployments. Report: {args.output}")
