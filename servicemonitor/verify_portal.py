"""Portal/network integration probes. Only temporary resources created here are removed."""
import json
import subprocess
import time
import urllib.request


def verify_portal(config, port, auth, request, expect):
    token=config['services']['core']['environment'].get('PORTAL_CATALOG_TOKEN','')
    reader={'Authorization':'Bearer '+token}
    def api(path, body=None):
        status,data=request(path,port,body,auth)
        if status!=200: raise RuntimeError(f'Portal probe {path}: HTTP {status}')
        return data
    def rid(v): return v.get('id') or v['_id']['$oid']
    def catalog():
        status,data=request('/api/portal/catalog',port,headers=reader)
        expect('Portal reader authenticates',status,200)
        expect('Portal catalog is complete',data.get('complete'),True)
        return data['deployments']
    def docker(args, input=None):
        result=subprocess.run(['docker',*args],input=input,text=True,capture_output=True)
        if result.returncode: raise RuntimeError('Portal Docker probe failed: '+args[0])
        return result.stdout.strip()
    def job(kind,id):
        update=api('/execute/'+kind,{'stack':id,'services':[]})
        until=time.monotonic()+120
        while time.monotonic()<until:
            result=api('/read/GetUpdate',{'id':rid(update)})
            if result['status']=='Complete':
                if not result.get('success'):
                    stages=[x.get('stage','') for x in result.get('logs',[]) if not x.get('success',True)]
                    details='; '.join(x.get('stderr','')[:1800] for x in result.get('logs',[]) if not x.get('success',True))
                    raise RuntimeError('Portal '+kind+' probe failed at '+', '.join(stages)+': '+details)
                return
            time.sleep(1)
        raise RuntimeError('Portal deployment job did not finish')
    expect('Portal rejects absent token',request('/api/portal/catalog',port)[0],401)
    expect('Portal rejects management session as read token',request('/api/portal/catalog',port,headers=auth)[0],401)
    management_status,_=request('/read/ListStacks',port,{},reader)
    expect(f'Portal token cannot authenticate management API (HTTP {management_status})',management_status in (401,403),True)
    catalog()
    for mode in ('bridge','host'):
        url=f'http://{"127.0.0.1" if mode=="host" else "host.docker.internal"}:{port}/api/portal/catalog'
        code="import json,sys,urllib.request; x=json.load(sys.stdin); r=urllib.request.Request(x['url'],headers={'Authorization':'Bearer '+x['token']}); o=urllib.request.build_opener(urllib.request.ProxyHandler({})); d=json.load(o.open(r,timeout=10)); assert d['complete'] is True"
        docker(['run','--rm','-i','--pull','never','--network',mode,'--add-host','host.docker.internal:host-gateway','--entrypoint','python',config['services']['assistant']['image'],'-c',code],json.dumps({'url':url,'token':token}))
        print('PASS: Authenticated catalog callable from '+mode+' service')
    targets=api('/access/targets')
    local_name=config['services']['core']['environment'].get('KOMODO_FIRST_SERVER_NAME','Local')
    target=next((t for t in targets if t['name']==local_name),None)
    if not target: raise RuntimeError('Cannot locate same-host target for portal probe')
    deadline=time.monotonic()+90
    while api('/read/GetServerState',{'server':target['id']}).get('status') != 'Ok':
        if time.monotonic() >= deadline: raise RuntimeError('Periphery did not become ready for portal probes')
        time.sleep(1)
    access=api('/access/status')
    ownership={}
    if access['active']:
        owner=next((g for g in access['groups'] if g.get('platform_admin')),None)
        if owner is None:
            raise RuntimeError('Portal probe requires a platform administrator group when group access is active')
        ownership['owner_group_id']=rid(owner)
    suffix=str(time.time_ns()); name='cicd-portal-'+suffix
    image=config['services']['assistant']['image']
    # Exercise managed storage only on a new temporary directory and a probe stack.
    # Never import, change or remove an existing workload's files.
    import os, tempfile
    from pathlib import Path
    def storage(op, **fields):
        return api('/access/storage',dict(op=op,server=target['id'],**fields))
    expect('Admin can list volume targets',any(s['id']==target['id'] for s in storage('servers')['servers']),True)
    expect('Volume registry available',isinstance(storage('list')['rows'],list),True)
    badge=config['services']['core']['environment'].get('DEPLOY_MONITOR_VERSION','').strip().lstrip('vV')
    if badge and len(badge)<=48 and all(c.isascii() and (c.isalnum() or c in '.+-_') for c in badge):
        expect('Core display version matches environment',api('/read/GetCoreInfo',{}).get('display_version')==badge,True)
    created=[]; mock=None; directory=None; volume=None; test_group=None
    try:
        compose={'services':{'web':{'image':image,'entrypoint':['python','-m','http.server','8080'],'ports':['0:8080'],'healthcheck':{'disable':True}}}}
        ep={'endpoint_id':'','name':'Probe','service':'web','target_port':8080,'scheme':'http','subdomain':'probe-'+suffix,'access_mode':'private','primary':True}
        resource=api('/write/CreateStack',{'name':name,**ownership,'config':{'server_id':target['id'],'file_contents':json.dumps(compose),'run_build':False,'auto_pull':False,'send_alerts':False,'portal_endpoints':[ep],'hub_notify_services':['web']}})
        id=rid(resource);created.append(id)
        if ownership:
            # No members or Everyone grant. Never transfer a real workload.
            test_group=rid(api('/write/CreateUserGroup',{'name':'cicd-owners-'+suffix}))
            transfer=dict(target=dict(type='Stack',id=id),permission=dict(level='None',specific=[]),owner=True,group_id=test_group)
            expect('Wrong deployment confirmation rejected',request('/access/grant',port,dict(transfer,confirmation='wrong'),auth)[0]!=200,True)
            for group_id in (test_group,ownership['owner_group_id']):
                api('/access/grant',dict(transfer,confirmation=name,group_id=group_id))
                current=api('/access/resource',dict(target=transfer['target']))
                expect('Deployment owner changed',current['owner_group_id']==group_id,True)
        expect('New deployment defaults gateway-only',resource['config']['gateway_only'],True)
        expect('New deployment defaults portal visibility',resource['config']['portal_enabled'],True)
        expect('New deployment defaults the gateway upload limit', resource['config']['portal_max_body_size'], '1g')
        updated = api('/write/UpdateStack', {'id':id, 'config':{'portal_max_body_size':'512m'}})
        expect('Custom gateway upload limit saved', updated['config']['portal_max_body_size'], '512m')
        updated = api('/write/UpdateStack', {'id':id, 'config':{'portal_max_body_size':''}})
        expect('Clearing the gateway upload limit restores the default', updated['config']['portal_max_body_size'], '1g')
        expect('Admin cannot disable mandatory gateway policy', request('/write/UpdateStack',port,{'id':id,'config':{'gateway_only':False}},auth)[0] != 200, True)
        for reserved in (9000,9050,9100):
            expect(f'Reserved host port {reserved} rejected', request('/write/UpdateStack',port,{'id':id,'config':{'port_overrides':[{'service':'web','target':8080,'protocol':'tcp','published':reserved}]}},auth)[0] != 200, True)
        saved=resource['config']['portal_endpoints'][0]
        expect('Stable endpoint ID generated',bool(saved['endpoint_id']),True)
        portal_entry = next((entry for entry in catalog() if entry['deployment_id'] == id), None)
        expect('Unstarted deployment appears in catalog', portal_entry is not None, True)
        expect('Catalog includes the default gateway upload limit', portal_entry['portal_max_body_size'], '1g')
        status,_=request('/write/CreateStack',port,{'name':name+'-duplicate',**ownership,'config':{'portal_endpoints':[ep]}},auth)
        expect('Duplicate subdomain rejected',status!=200,True)
        expect('New probe has no persistent mounts',storage('check',stack=id)['mounts'],[])
        if os.access('/data',os.W_OK):
            directory=Path(tempfile.mkdtemp(prefix='dm-probe-',dir='/data'))
            (directory/'sentinel').write_text(suffix)
            os.chmod(directory,0o755)
            volume=storage('import',name=name,source=str(directory),sharing='Exclusive',kind='bind',**ownership)['id']
            if ownership:
                registered=next(v for v in storage('list')['rows'] if v['id']==volume)
                expect('Volume owner matches selection',registered['owner_group_id']==ownership['owner_group_id'],True)
                invalid=dict(op='edit',id=volume,server=target['id'],name=name,sharing='Exclusive',owner_group_id='invalid',confirmation=name)
                expect('Unknown volume owner rejected',request('/access/storage',port,invalid,auth)[0]!=200,True)
                edit=dict(op='edit',id=volume,server=target['id'],name=name,sharing='Exclusive',owner_group_id=test_group)
                expect('Volume transfer requires confirmation',request('/access/storage',port,edit,auth)[0]!=200,True)
                for group_id in (test_group,ownership['owner_group_id']):
                    storage('edit',id=volume,name=name,sharing='Exclusive',owner_group_id=group_id,confirmation=name)
                    actual=next(v for v in storage('list')['rows'] if v['id']==volume)
                    expect('Volume owner changed',actual['owner_group_id']==group_id,True)
            mapping=dict(service='web',target='/probe-storage',app_env='PROBE_DIR')
            storage('attach',stack=id,id=volume,mount=mapping)
            expect('Saved mount awaits deploy',storage('check',stack=id)['pending'],True)
        else:
            print('SKIP: no writable /data for disposable mount probe')
        job('DeployStack',id)
        # Startup completed before the temporary receiver is created.
        deadline=time.monotonic()+40
        container=None
        while time.monotonic()<deadline:
            services=api('/read/ListStackServices',{'stack':id})
            container=next((s.get('container') for s in services if s['service']=='web' and s.get('container')),None)
            if container and container.get('state')=='running': break
            time.sleep(1)
        if not container: raise RuntimeError('Probe container not observed')
        cid=container['id']
        if volume:
            expect('Managed mount active',not storage('check',stack=id)['pending'],True)
            expect('In-use registry state',next(v for v in storage('list')['rows'] if v['id']==volume)['status'],'In Use')
            expect('Container can read original file via path variable',docker(['exec',cid,'python','-c',"import os,pathlib; print((pathlib.Path(os.environ['PROBE_DIR'])/'sentinel').read_text())"])==suffix,True)
            expect('In-use unregister rejected',request('/access/storage',port,dict(op='unregister',server=target['id'],id=volume,confirmation=name),auth)[0]!=200,True)
        details=json.loads(docker(['inspect',cid]))[0]
        bindings=details['NetworkSettings']['Ports']['8080/tcp']
        expect('All actual website bindings are loopback',all(p['HostIp']=='127.0.0.1' for p in bindings),True)
        expect('Workload does not use host network',details['HostConfig']['NetworkMode']!='host',True)
        expect('Selected app joined private notification bridge','service-hub-notify' in details['NetworkSettings']['Networks'],True)
        network=json.loads(docker(['network','inspect','service-hub-notify']))[0]
        expect('Notification bridge is internal',network['Internal'],True)
        host_port=bindings[0]['HostPort']
        expect('Dynamic host port avoids reserved range', not 9000<=int(host_port)<=9100, True)
        expect('Bridge services have a host gateway alias', 'host.docker.internal:host-gateway' in details['HostConfig']['ExtraHosts'], True)
        opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open('http://127.0.0.1:'+host_port,timeout=5) as response:expect('Host gateway can reach application',response.status,200)
        # Another ordinary bridge cannot use the host's published address to bypass gateway.
        probe="import socket; s=socket.socket(); s.settimeout(3); assert s.connect_ex(('host.docker.internal',"+host_port+")) != 0"
        docker(['run','--rm','--pull','never','--network','bridge','--add-host','host.docker.internal:host-gateway','--entrypoint','python',image,'-c',probe])
        print('PASS: Direct published port denied from an unrelated Docker bridge (remote LAN still requires separate verification)')
        # Use a unique alias, never impersonate an already installed future Hub.
        mock='cicd-notify-'+suffix
        docker(['run','-d','--pull','never','--name',mock,'--network','service-hub-notify','--network-alias',mock,'--entrypoint','python',image,'-m','http.server','8080'])
        check="import urllib.request,time; url='http://"+mock+":8080'; r=None\nfor _ in range(20):\n try:\n  r=urllib.request.urlopen(url,timeout=2); break\n except OSError: time.sleep(.2)\nassert r and r.status==200"
        docker(['exec','-i',cid,'python','-'],check)
        expect('Mock notification receiver publishes no host port',json.loads(docker(['inspect',mock]))[0]['HostConfig']['PortBindings'] in (None,{}),True)
        print('PASS: App can reach private future-receiver network without publishing its port')
        job('DestroyStack',id)
        stopped=next(v for v in catalog() if v['deployment_id']==id)
        expect('Down keeps endpoint identity',stopped['endpoints'][0]['endpoint_id'],saved['endpoint_id'])
        expect('Down never advertises an active upstream',stopped['endpoints'][0]['upstream_url'],None)
        api('/write/DeleteStack',{'id':id});created.remove(id)
        if volume:
            expect('Deleting deployment releases the retained volume',next(v for v in storage('list')['rows'] if v['id']==volume)['status'],'Available')
            expect('Retained data unchanged',(directory/'sentinel').read_text()==suffix,True)
            new_stack=api('/write/CreateStack',{'name':name+'-reattach',**ownership,'config':{'server_id':target['id'],'file_contents':json.dumps(compose),'run_build':False,'auto_pull':False,'send_alerts':False}})
            second=rid(new_stack)
            created.append(second)
            storage('attach',stack=second,id=volume,mount=mapping)
            job('DeployStack',second)
            second_cid=docker(['ps','-q','--filter','label=com.docker.compose.project='+name+'-reattach','--filter','label=com.docker.compose.service=web'])
            expect('Reattached deployment reads the original sentinel',docker(['exec',second_cid,'python','-c',"import os,pathlib; print((pathlib.Path(os.environ['PROBE_DIR'])/'sentinel').read_text())"])==suffix,True)
            job('DestroyStack',second)
            api('/write/DeleteStack',{'id':second})
            created.remove(second)
        expect('Delete removes catalog entry',any(v['deployment_id']==id for v in catalog()),False)
    finally:
        import sys
        already_failed=sys.exc_info()[0] is not None
        cleanup_errors=[]
        if mock:
            try: docker(['rm','-f',mock])
            except RuntimeError as error: cleanup_errors.append(str(error))
        for id in reversed(created):
            try: job('DestroyStack',id)
            except RuntimeError as error: cleanup_errors.append(str(error))
            finally:
                try: api('/write/DeleteStack',{'id':id})
                except RuntimeError as error: cleanup_errors.append(str(error))
        if volume:
            try: storage('unregister',id=volume,confirmation=name)
            except RuntimeError as error: cleanup_errors.append(str(error))
        if test_group:
            try: api('/write/DeleteUserGroup',{'id':test_group})
            except RuntimeError as error: cleanup_errors.append(str(error))
        if directory and not cleanup_errors:
            (directory/'sentinel').unlink(missing_ok=True)
            directory.rmdir()
        if cleanup_errors:
            print('Portal cleanup details: '+'; '.join(cleanup_errors))
            if not already_failed: raise RuntimeError('Portal probe cleanup failed')
        else: print('PASS: Temporary portal deployments removed; shared notification network retained')
