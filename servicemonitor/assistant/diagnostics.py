"""Small, deterministic deployment diagnostics; never mutate a workload."""
import re
import yaml

PORT_ERROR = re.compile(r'address already in use|port is already allocated|failed to bind (?:host )?port|bind.*(?:address|port).*in use|host port conflict', re.I)

def failure_kind(text):
    if PORT_ERROR.search(text): return 'port_conflict'
    if re.search(r'invalid[^\n]*port|port[^\n]*(?:invalid|out of range)|Port mappings',text,re.I): return 'port_settings'
    if re.search(r'no container(?:s)? found|no such container|containers no longer exist',text,re.I): return 'no_containers'
    if re.search(r'no such image|image.*not found|Docker release (?:operation|image)|pull access denied|manifest unknown|toomanyrequests|tls handshake timeout',text,re.I): return 'image'
    return 'unknown'

def failed_logs(update):
    # Prefer failed stages, preserve the stage name, and never return whole Compose config.
    logs=update.get('logs',[])
    failed=[x for x in logs if not x.get('success',True)]
    return '\n\n'.join((str(x.get('stage',''))+'\n'+str(x.get('stderr') or x.get('stdout') or '')[-3500:]) for x in (failed or logs[-2:]))[-7000:]

def service_evidence(services):
    return [dict(service=s.get('service'),state=(s.get('container') or {}).get('state',s.get('state')),
                 status=(s.get('container') or {}).get('status'),
                 container=(s.get('container') or {}).get('name'),
                 container_id=(s.get('container') or {}).get('id')) for s in services]

def verification_report(services):
    return dict(services=service_evidence(services),
                application_initialization='unverified', http_login='unverified', file_operations='unverified',
                next_steps=['Read the deployment README for one-time initialization and the required container user.',
                            'Open the service link and verify login; enter credentials only in the application.',
                            'For file services, verify upload and download with a non-sensitive test file.'])

def needs_deploy(services):
    return not services or any(not s.get('container') for s in services)

def scan_ports(stack):
    config=stack['config']; info=stack.get('info',{})
    paths=config.get('file_paths') or ['compose.yaml']
    files={f['path']:f['contents'] for f in info.get('remote_contents',[])}
    files.update({f['path']:f['contents'] for f in config.get('managed_files',[])})
    if not config.get('repo') and config.get('file_contents'): files[paths[0]]=config['file_contents']
    env={}
    for line in config.get('environment','').splitlines():
        m=re.match(r'^\s*(?:export\s+)?([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(.*?)\s*$',line)
        if m: env[m[1]]=m[2].strip('\'"')
    warnings=[]; rows=[]
    if len(paths)!=1: return [],['Multiple Compose files require review in Ports & Links; automatic port rewriting is disabled.']
    text=files.get(paths[0])
    if text is None: return [],['Compose contents are unavailable. Refresh source files before checking ports.']
    try: doc=yaml.safe_load(text)
    except yaml.YAMLError: return [],['Invalid Compose YAML. Fix configuration before changing ports.']
    if not isinstance(doc,dict) or not isinstance(doc.get('services'),dict): return [],['Compose services are missing.']
    if doc.get('include'): return [],['Compose includes cannot be resolved by this preview. Review Ports & Links.']
    def resolve(value):
        def replace(m):
            key,op,default,simple=m.groups(); val=env.get(key or simple)
            if val is not None and (val or op!=':-'): return val
            if op: return default or ''
            raise ValueError('Unresolved environment variable '+(key or simple))
        return re.sub(r'\$\{([A-Za-z_][A-Za-z_0-9]*)(?:(:-|-)([^}]*))?\}|\$([A-Za-z_][A-Za-z_0-9]*)',replace,str(value))
    for service,spec in doc['services'].items():
        if not isinstance(spec,dict): continue
        if spec.get('network_mode') or spec.get('extends'):
            warnings.append(service+': network_mode/extends requires manual review'); continue
        for raw in spec.get('ports',[]):
            try:
                if isinstance(raw,dict):
                    target=int(resolve(raw['target'])); published=int(resolve(raw['published'])) if raw.get('published') is not None else None
                    protocol=resolve(raw.get('protocol','tcp')); ip=resolve(raw.get('host_ip','0.0.0.0'))
                elif isinstance(raw,str):
                    value=resolve(raw); address,_,protocol=value.partition('/'); protocol=protocol or 'tcp'
                    m=re.fullmatch(r'(?:(?:\[([^\]]+)\]|([^:]+)):)?(\d+):(\d+)',address)
                    if not m: raise ValueError('Port ranges, dynamic ports or unsupported syntax')
                    ip=m[1] or m[2] or '0.0.0.0';published=int(m[3]);target=int(m[4])
                else: raise ValueError('Use quoted port mappings')
                if not 1<=target<=65535 or published is not None and not 1<=published<=65535 or protocol not in ('tcp','udp'): raise ValueError('Invalid port or protocol')
                override=next((o for o in config.get('port_overrides',[]) if (o['service'],o['target'],o.get('protocol','tcp'))==(service,target,protocol)),None)
                rows.append(dict(service=service,target=target,published=override['published'] if override else published,protocol=protocol,host_ip='127.0.0.1'))
            except (ValueError,KeyError,TypeError) as e: warnings.append(service+': '+str(e))
    keys=[(r['service'],r['target'],r['protocol']) for r in rows]
    if len(set(keys))!=len(keys): return [],warnings+['Duplicate port mappings are ambiguous; edit Compose manually.']
    return rows,warnings

def overlaps(a,b):
    return a==b or a in ('','0.0.0.0','::') or b in ('','0.0.0.0','::')

def port_report(stack,services,containers,inventory_available=True):
    rows,warnings=scan_ports(stack)
    own={s['container'].get('id') for s in services if s.get('container')}
    occupied=[]
    for c in containers:
        if c.get('state','').lower() not in ('running','restarting','paused'): continue
        for p in c.get('ports',[]):
            if p.get('PublicPort'): occupied.append(dict(published=p['PublicPort'],protocol=p.get('Type','tcp'),host_ip=p.get('IP') or '0.0.0.0',container=c.get('name'),own=c.get('id') in own))
    taken={p['published'] for p in occupied}|{p['published'] for p in rows if p['published']}
    for row in rows:
        conflict=[p for p in occupied if not p['own'] and p['published']==row['published'] and p['protocol']==row['protocol'] and overlaps(p['host_ip'],row['host_ip'])]
        duplicates=[p for p in rows if p is not row and p['published']==row['published'] and p['protocol']==row['protocol'] and overlaps(p['host_ip'],row['host_ip'])]
        row['conflicts']=[p['container'] for p in conflict]+[p['service'] for p in duplicates]
        start=max(1024,(row['published'] or 18079)+1)
        candidates=[]
        for n in range(start,min(start+200,65536)):
            if n not in taken and not 9000<=n<=9100:
                candidates.append(n); taken.add(n)
                if len(candidates)==3: break
        row['suggestions']=candidates
    if not inventory_available: warnings.append('Server container inventory is not permitted or unavailable; suggestions are unverified.')
    warnings.append('Container inventory is a snapshot, not a host socket reservation. Non-Docker listeners and changes before deployment may still cause conflicts.')
    return dict(ports=rows,warnings=warnings,inventory_available=inventory_available)

def network_report(stack, services):
    """Desired settings vs actual bindings; never probes or requires Service Hub."""
    config=stack.get('config',{})
    gateway=True
    selected=config.get('hub_notify_services',[])
    warnings=[]; blockers=[]; exposed=[]; host=[]; connected=[]
    paths=config.get('file_paths') or ['compose.yaml']
    files={f['path']:f['contents'] for f in stack.get('info',{}).get('remote_contents',[])}
    files.update({f['path']:f['contents'] for f in config.get('managed_files',[])})
    if not config.get('repo') and config.get('file_contents'): files[paths[0]]=config['file_contents']
    text=files.get(paths[0])
    if len(paths)!=1 or not text: warnings.append('Network preview is incomplete; resolved Compose is checked before deployment.')
    else:
        try:
            doc=yaml.safe_load(text)
            for name,spec in (doc.get('services') or {}).items():
                if spec.get('network_mode'):
                    host.append(name)
                    if spec.get('network_mode') != 'none' or name in selected or spec.get('ports'): blockers.append(name+': use bridge networking for managed gateway/notifications; host network belongs to the separate gateway.')
            missing=set(selected)-set(doc.get('services') or {})
            if missing: blockers.append('Notification services no longer in Compose: '+', '.join(sorted(missing)))
        except (yaml.YAMLError,AttributeError,TypeError): warnings.append('Compose network preview unavailable; fix or refresh source.')
    rows,_=scan_ports(stack)
    for row in rows:
        if row.get('published') and 9000<=row['published']<=9100:
            blockers.append(f"{row['service']}: host ports 9000–9100 are reserved for the gateway")
    for s in services:
        c=s.get('container') or {}
        if c.get('network_mode')=='host': exposed.append(str(s.get('service','container'))+': host network; application bind address must be checked')
        for p in c.get('ports',[]):
            if p.get('PublicPort') and p.get('IP') not in ('127.0.0.1','::1'):
                exposed.append(f"{s.get('service')}: {p.get('IP') or 'all interfaces'}:{p['PublicPort']}")
        if 'service-hub-notify' in c.get('networks',[]): connected.append(s.get('service'))
    if exposed: warnings.append('Current direct IP:port bindings may bypass Cloudflare. Saving settings does not change running containers; review Deploy.')
    return dict(gateway_only=gateway,gateway_only_enforced=True,reserved_host_ports=[9000,9100],gateway_requires_host_network=True,application_network='bridge',host_or_shared_services=host,
                blockers=blockers,warnings=warnings,current_direct_exposure=exposed,notification_services=selected,
                notification_connected_services=connected,notification_url='http://service-hub-notify:8080/api/v1/notifications',
                hub_availability='not_required_or_probed',token_required='Separate per-service Hub token in secret/environment settings; never paste into chat.')
