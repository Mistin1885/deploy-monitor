#!/usr/bin/env python3
"""Apply a source-reviewed, fingerprinted plan to named Deployments only.

No import, image pull/build, volume deletion, external project mutation or rollback.
"""
import argparse
import datetime
import json
import time
import urllib.error
import urllib.request
from pathlib import Path
from cicd import D, private_dir, write_json
from network_audit import api_client, collect, command, digest


def identity(item):
    return item.get('id') or item['_id']['$oid']


def project_containers(rows, project):
    return sorted([r for r in rows if r['project'] == project], key=lambda r:r['service'] or r['name'])


def invariant(rows):
    return {r['service'] or r['name']:{'image_id':r['image_id'],'mounts':sorted(r['mounts'],key=lambda m:m['target'])} for r in rows}


def job(api, id, version):
    body={'stack':id,'services':[]}
    if version: body['release_version']=version
    update=api('/execute/DeployStack',body);uid=identity(update)
    deadline=time.monotonic()+600
    while time.monotonic()<deadline:
        update=api('/read/GetUpdate',{'id':uid})
        if update['status']=='Complete':
            if not update.get('success'):
                stages=[log.get('stage','') for log in update.get('logs',[]) if not log.get('success',True)]
                raise RuntimeError(f'Deploy failed: update {uid}, stages {stages}')
            return uid
        time.sleep(2)
    raise RuntimeError(f'Deploy still running after timeout: update {uid}; inspect before retrying')


def http_ready(port):
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline=time.monotonic()+90
    while time.monotonic()<deadline:
        try:
            with opener.open(f'http://127.0.0.1:{port}/',timeout=5) as response:
                if response.status < 400: return
        except (OSError,urllib.error.URLError): pass
        time.sleep(2)
    raise RuntimeError(f'Loopback HTTP probe failed on port {port}')


def apply(output):
    plan=json.loads((D/'network-migration-plan.json').read_text())
    if plan.get('scope')!='reviewed-deployments-only' or not plan.get('deployments'):
        raise RuntimeError('An explicit reviewed plan is required')
    before=collect(); api=api_client()
    projects={p['project'] for p in plan['deployments']}
    untouched={r['name']:r['id'] for r in before['containers'] if r['project'] not in projects}
    entries=[]
    # Validate the entire plan before making any change.
    for entry in plan['deployments']:
        stack=api('/read/GetStack',{'stack':entry['id']})
        if stack['name']!=entry['name'] or digest(stack['config'])!=entry['config_fingerprint']:
            raise RuntimeError(f"{entry['name']}: settings changed after review; audit again")
        rows=project_containers(before['containers'],entry['project'])
        if {r['id'] for r in rows}!=set(entry['container_ids']):
            raise RuntimeError(f"{entry['name']}: containers changed after review")
        if any(r['state']!='running' for r in rows):
            raise RuntimeError(f"{entry['name']}: unexpected non-running container; preserve state and review")
        version=entry.get('release_version')
        if version and stack.get('info',{}).get('deployed_release')!=version:
            raise RuntimeError(f"{entry['name']}: release changed")
        cfg=stack['config']
        if rows and not version and (cfg.get('run_build') or cfg.get('auto_pull') or cfg.get('repo') or cfg.get('linked_repo') or cfg.get('destroy_before_deploy')):
            raise RuntimeError('Current-image redeploy requires a retained version or a local no-build/no-pull Compose source')
        # Only names of variables are reported, never their values.
        refs=[line.split('=',1)[0] for line in cfg.get('environment','').splitlines() if '=' in line and ('host.docker.internal' in line or '127.0.0.1:' in line)]
        if refs: raise RuntimeError(f"{entry['name']}: review host-address environment references: {refs}")
        entries.append((entry,stack,rows))
    backup=private_dir(output.parent/'network-migration-backup')
    write_json(backup/'settings.json',[stack for _,stack,_ in entries])
    results={'started_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'scope':sorted(projects),'deployments':[],'status':'running'}
    write_json(output,results)
    try:
        for entry,stack,rows in entries:
            id=entry['id'];name=entry['name']
            current=api('/read/GetStack',{'stack':id})
            if digest(current['config'])!=entry['config_fingerprint']:
                raise RuntimeError(name+': settings changed during migration')
            updated=api('/write/UpdateStack',{'id':id,'config':{'gateway_only':True}})
            if not updated['config']['gateway_only']: raise RuntimeError(name+': policy update did not persist')
            item={'id':id,'name':name,'status':'settings_updated','was_running':bool(rows)}
            results['deployments'].append(item);write_json(output,results)
            if not rows:
                item['status']='kept_undeployed';write_json(output,results)
                print(f'PASS: {name}: policy saved; no containers started',flush=True)
                continue
            for port in entry['http_ports']: http_ready(port)
            if digest(api('/read/GetStack',{'stack':id})['config'])!=digest(updated['config']):
                raise RuntimeError(name+': settings changed before Deploy')
            item['update_id']=job(api,id,entry.get('release_version'))
            # Inspect Docker directly; Core's monitoring cache can lag behind completion.
            after=collect(); current=project_containers(after['containers'],entry['project'])
            if invariant(current)!=invariant(rows): raise RuntimeError(name+': image/mount invariant changed; inspect without automatic rollback')
            if any(r['exposed'] or r['reserved_ports'] or r['state']!='running' for r in current):
                raise RuntimeError(name+': runtime network/state verification failed')
            for port in entry['http_ports']: http_ready(port)
            for row in current:
                value=json.loads(command(['docker','inspect',row['id']]))[0]
                health=value['State'].get('Health',{}).get('Status')
                if health:
                    deadline=time.monotonic()+90
                    while health=='starting' and time.monotonic()<deadline:
                        time.sleep(2);health=json.loads(command(['docker','inspect',row['id']]))[0]['State']['Health']['Status']
                    if health!='healthy': raise RuntimeError(name+': container health did not pass')
            item.update(status='verified',image_and_mounts_preserved=True,ports=[p for r in current for p in r['ports']],container_ids=[r['id'] for r in current])
            write_json(output,results);print(f'PASS: {name}: loopback bindings, same images/mounts and HTTP verified',flush=True)
        after=collect()
        remaining={r['name']:r['id'] for r in after['containers'] if r['project'] not in projects}
        if remaining!=untouched: raise RuntimeError('Unrelated containers changed during migration; inspect concurrent activity')
        write_json(output.parent/'network-audit-after.json',after)
        results.update(status='passed',unrelated_container_ids_unchanged=True)
    except Exception as error:
        results.update(status='failed',error=str(error));raise
    finally:
        results['finished_at']=datetime.datetime.now(datetime.timezone.utc).isoformat();write_json(output,results)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',type=Path,required=True)
    apply(parser.parse_args().output)
