"""Bounded GitHub inspection, deployment-file policy, and deterministic handoff."""
import base64
import json
import re
from pathlib import PurePosixPath
from urllib.parse import quote, urlparse
import yaml
import persistence
from providers import request_json
from source_review import source_path, inspect_links, deployment_candidates, is_deployment_file, inspection_priority
from local_policy import inspect_source

FALLBACK_PROMPT = '''Prepare this repository for Deploy Monitor (Docker Compose on a Linux LAN server).
Inspect the actual project before changing files. Preserve application behavior.
1. Add or update Dockerfile, the Compose file and .dockerignore at explicit repository-relative paths. Default to docker-compose.yml for new projects. Preserve any existing configured Compose path.
2. Install dependencies from the project's manifests and lockfiles; update those files if dependencies are missing. Do not hardcode every language package in Dockerfile.
3. Use a production start command, listen on 0.0.0.0 inside the container, and document the container port. Make the published port configurable (for example 127.0.0.1:${APP_PORT:-20080}:3000). Suggest 20081 and 20082 as unverified alternatives if the host port is occupied. Respect assigned ranges and do not assume host access.
4. Keep build context and COPY paths inside the repo. Do not rely on files from the developer's machine. Avoid privileged containers, host networking and Docker socket mounts.
5. Inventory databases, SQLite, uploads, generated files and in-memory state. Report per-service writable paths, ownership, host versus container variables and any missing persistence. For durable in-memory data implement local storage, preserve existing files and verify with a disposable container recreation test. Describe stateless services explicitly. List each service and container directory for Deploy Monitor managed storage. Ordinary users must attach platform directories before deployment. Avoid hardcoded host paths and unmanaged Docker volumes. If a specific host data path is requested, preserve that requirement and explain its exact bind mount and ownership needs; Deploy Monitor administrators can explicitly review /data/<directory> mappings. Do not put secrets or production data in the image/repository. Provide .env.example with placeholders; distinguish build-time public variables from server-only secrets.
6. All required runtime services and persistent data must be on premises. Block cloud databases such as hosted Supabase, Firebase, Neon, PlanetScale, Turso or Atlas, and inspect cloud storage, identity, cache/queues, realtime, search/vector and required inference/API dependencies. Prepare a repository-specific migration plan to local PostgreSQL or another suitable self-hosted service, including authentication, RLS/ACL, storage and data compatibility. Do not merely change a URL or replace all data models with PostgreSQL. Preserve existing data; never reset databases, run destructive migrations or silently change authentication. Optional cloud features must be disabled by default and must not be necessary for core operation. Report incomplete evidence as unverified and recheck the pushed source before deployment.
7. Add a health check only when it accurately tests this app. Verify docker compose config, build, startup and HTTP behavior; report what was actually tested.
8. Cloudflare/Nginx ingress requires application bridge networking and loopback published ports. Host ports 9000–9100 are reserved; the future gateway listens on 127.0.0.1:9000. Service-to-service calls use Docker DNS, not host.docker.internal with loopback-bound ports. Host networking belongs only to the separately configured gateway. For optional Hub notifications, accept SERVICE_HUB_NOTIFY_URL and a per-service token supplied through secrets. Send with a bounded timeout; absent/offline Hub must never fail the main task, startup or health check. Do not publish notification ports, add Hub depends_on or embed tokens. Platform settings can attach selected services to its private notification network.
9. Return the exact Deploy Monitor settings: repository branch, run directory, Compose path, Dockerfile path, build context, environment variable names, ports and volumes.
Commit these changes or provide their full contents for review. Then I will refresh the source in Deploy Monitor and deploy again.
Keep safe repository-internal relative symlinks. Identify broken, external or cyclic links individually and request review before removal or replacement. A fork alone does not repair links. Inspect existing Compose services: test/Playwright/proxy stacks may not be the intended application deployment.
If application architecture or database changes are required, explain them and ask for a decision before implementing them.'''

SECRET_PATTERNS = [
    (r'\b(?:gh[pousr]_[A-Za-z0-9_]{15,}|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{15,}|AIza[A-Za-z0-9_-]{20,})','[REDACTED]'),
    (r'(?im)(generated initial admin password[^\n]*:\s*)[^\s\n]+',r'\1[REDACTED]'),
    (r'(?i)(authorization\s*[:=]\s*)([^\n,]+)',r'\1[REDACTED]'),
    (r'(?i)((?:password|secret|api[_-]?key|token)\s*[=:]\s*[\"\x27]?)([^\s\"\x27,}\n]+)',r'\1[REDACTED]'),
    (r'(://[^/\s:@]+:)[^@\s]+@',r'\1[REDACTED]@'),
]

def redact(value, secrets=()):
    text=value if isinstance(value,str) else json.dumps(value,ensure_ascii=False)
    for secret in secrets:
        if secret and len(secret)>3: text=text.replace(secret,'[REDACTED]')
    for pattern,replacement in SECRET_PATTERNS:
        text=re.sub(pattern,replacement,text)
    return text

def repo_name(value):
    value=value.strip()
    if value.startswith('https://'):
        url=urlparse(value)
        if url.hostname!='github.com' or url.username or url.password or url.query or url.fragment:
            raise ValueError('Use a github.com repository URL without credentials.')
        value=url.path.strip('/')
    if value.endswith('.git'): value=value[:-4]
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+',value) or '..' in value:
        raise ValueError('Use owner/repository or https://github.com/owner/repository.')
    return value

def safe_path(path):
    if not isinstance(path,str) or not path or len(path)>240 or not re.fullmatch(r'[A-Za-z0-9_./-]+',path):
        raise ValueError('Invalid repository-relative file path')
    if path.startswith('/') or any(p in ('','..','.git') for p in path.split('/')):
        raise ValueError('Path must stay inside the repository and outside .git')
    return path.removeprefix('./')

def deployment_path(path):
    path=safe_path(path)
    name=PurePosixPath(path).name
    if not (name in ('.dockerignore','.env.example') or re.fullmatch(r'Dockerfile(?:\.[\w-]+)?',name)
            or re.fullmatch(r'(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml',name)):
        raise ValueError('Assistant edits are restricted to Dockerfile, Compose, .dockerignore and .env.example.')
    return path

def bind_mount(value, service):
    if isinstance(value, str):
        parts=value.split(':'); source=parts[0]
        if not source.startswith(('/','.','~','$')) and 'docker.sock' not in value: return None
        if len(parts) not in (2,3) or (len(parts)==3 and parts[2] not in ('ro','rw')):
            raise ValueError('Host mounts need an explicit source:target[:ro|rw] mapping')
        target=parts[1]; read_only=len(parts)==3 and parts[2]=='ro'
    elif isinstance(value, dict):
        if value.get('type')!='bind':
            if value.get('type') not in ('volume','tmpfs') or str(value.get('source','')).startswith(('/','.','~','$')):
                raise ValueError('Unsupported volume definition')
            return None
        if set(value)-{'type','source','target','read_only','bind'} or set(value.get('bind') or {})-{'create_host_path'}:
            raise ValueError('Advanced bind mount options require manual setup')
        source=value.get('source',''); target=value.get('target',''); read_only=value.get('read_only',False)
        if not isinstance(read_only,bool): raise ValueError('Mount read_only must be boolean')
    else: raise ValueError('Invalid volume definition')
    if not isinstance(source,str) or not source.startswith('/data/'):
        raise ValueError('Reviewed host storage is restricted to an explicit /data/<directory> path; other host paths require manual setup')
    source_path(source[1:])
    if not isinstance(target,str) or not target.startswith('/') or target=='/':
        raise ValueError('Host mount needs an absolute container directory other than /')
    source_path(target[1:])
    if 'docker.sock' in source+target:
        raise ValueError('Docker socket mounts are outside assistant deployment preparation')
    return dict(service=service,source=source,target=target,read_only=read_only)

def host_mounts(files):
    mounts=[]
    for file in files:
        if file['path'].endswith(('.yaml','.yml')):
            data=yaml.safe_load(file['contents'])
            if not isinstance(data,dict): continue
            for name,service in (data.get('services') or {}).items():
                for volume in service.get('volumes',[]):
                    mount=bind_mount(volume,name)
                    if mount and mount not in mounts: mounts.append(mount)
    return mounts

def validate_files(files, allow_bind_mounts=False):
    if not isinstance(files,list) or not 1<=len(files)<=12: raise ValueError('Provide 1–12 deployment files')
    from script_apps import validate_bundle, ROOT
    generated = validate_bundle(files)
    seen=set()
    for file in files:
        if not isinstance(file,dict) or set(file)-{'path','contents'}: raise ValueError('Invalid deployment file')
        is_script = generated and file['path'].startswith(ROOT + '/')
        path=safe_path(file['path']) if is_script else deployment_path(file['path'])
        if path in seen: raise ValueError('Duplicate file path')
        seen.add(path)
        text=file['contents']
        if not isinstance(text,str) or len(text.encode())>64000 or '\0' in text: raise ValueError('Invalid file contents')
        if any(re.search(pattern,text) for pattern,_ in SECRET_PATTERNS[:1]):
            raise ValueError('Remove credentials from deployment files')
        if path.endswith(('.yaml','.yml')) and not is_script:
            try: data=yaml.safe_load(text)
            except yaml.YAMLError as e: raise ValueError('Invalid Compose YAML: '+str(e)[:600]) from None
            if not isinstance(data,dict) or not isinstance(data.get('services'),dict) or not data['services']:
                raise ValueError('Compose must contain services')
            for volume in (data.get('volumes') or {}).values():
                if isinstance(volume,dict) and (volume.get('driver_opts') or volume.get('driver') not in (None,'local')):
                    raise ValueError('Custom volume drivers and host mount options require manual setup')
            for section in ('secrets','configs'):
                for entry in (data.get(section) or {}).values():
                    if isinstance(entry,dict) and entry.get('file'): safe_path(entry['file'])
            if data.get('include'): raise ValueError('Compose include requires manual review outside the assistant')
            for name,s in data['services'].items():
                if not isinstance(s,dict): raise ValueError('Invalid service')
                if s.get('privileged') or s.get('network_mode')=='host' or s.get('pid')=='host' or s.get('ipc')=='host' or s.get('devices') or s.get('cap_add'):
                    raise ValueError('Privileged/host access is outside assistant deployment preparation')
                for entry in ([s['env_file']] if isinstance(s.get('env_file'),str) else s.get('env_file',[])):
                    safe_path(entry.get('path','') if isinstance(entry,dict) else entry)
                if s.get('extends'): raise ValueError('Compose extends requires manual review')
                for v in s.get('volumes',[]):
                    if bind_mount(v,name) and not allow_bind_mounts:
                        raise ValueError('Host storage needs an administrator review of the exact /data directory and container mapping. Do not silently substitute a named volume.')
                build=s.get('build')
                if build:
                    context=build.get('context','.') if isinstance(build,dict) else build
                    if context!='.': safe_path(context)
                    if ':' in context or '$' in context: raise ValueError('Build context must be local to this repository')
                    if isinstance(build,dict):
                        safe_path(build.get('dockerfile','Dockerfile'))
                        if build.get('privileged') or build.get('entitlements') or build.get('network')=='host' or build.get('additional_contexts'):
                            raise ValueError('Build host access/additional contexts require manual setup')
    return files

class Github:
    def __init__(self, repo, token=''):
        self.repo=repo_name(repo)
        self.headers={'Accept':'application/vnd.github+json','User-Agent':'Deploy-Monitor-Assistant','X-GitHub-Api-Version':'2022-11-28'}
        if token: self.headers['Authorization']='Bearer '+token

    def request(self,path,body=None,method=None):
        return request_json('https://api.github.com/repos/'+self.repo+('/'+path if path else ''),body,self.headers,method)

    def branches(self):
        metadata=self.request('')
        default=metadata.get('default_branch')
        if not isinstance(default,str) or not default:
            raise ValueError('GitHub did not return a default branch. Check whether the repository has an initial commit.')
        rows=self.request('branches?per_page=100')
        names=[row['name'] for row in rows if isinstance(row,dict) and isinstance(row.get('name'),str)]
        return dict(default_branch=default,branches=list(dict.fromkeys([default,*names])),has_more=len(rows)==100)

    def branch_head(self,branch):
        if not isinstance(branch,str) or not branch.strip() or len(branch)>250 or any(ord(c)<32 for c in branch):
            raise ValueError('Enter a branch name of 1–250 characters.')
        try:
            return self.request('branches/'+quote(branch,safe=''))['commit']['sha']
        except ValueError as e:
            if getattr(e,'status',None) in (404,422):
                raise ValueError(f'Branch "{branch}" is not available in {self.repo}. Select an existing branch from the card; '
                    'a tag must first be used to create a branch in your fork. A private branch also requires repository access.') from None
            raise

    def head(self,branch):
        return self.request('commits/'+quote(branch,safe=''))['sha']

    def file(self,path,commit):
        path=source_path(path)
        if PurePosixPath(path).name.startswith('.env') and not path.endswith('.env.example'):
            raise ValueError('Secret environment files are excluded')
        if any(x in path.lower() for x in ['credential','id_rsa','.pem','.key']): raise ValueError('Sensitive file is excluded')
        result=self.request('contents/'+quote(path,safe='/')+'?ref='+quote(commit,safe=''))
        if not isinstance(result,dict) or result.get('type')!='file' or result.get('size',0)>64000:
            raise ValueError('Only regular text files up to 64 KB can be inspected')
        return base64.b64decode(result.get('content',''),validate=False).decode('utf-8')

    def inspect(self,branch):
        sha=self.head(branch)
        tree=self.request('git/trees/'+sha+'?recursive=1')
        entries=[x for x in tree.get('tree',[]) if x.get('type')=='blob' and x.get('mode') in ('100644','100755')]
        # Retain the API's complete path evidence; bound only the model view.
        # Alphabetical truncation discards root/deploy files in large app trees.
        paths=sorted((x['path'] for x in entries), key=inspection_priority)
        selected=[]
        for path in paths:
            name=PurePosixPath(path).name.lower()
            if name in ('package.json','pyproject.toml','requirements.txt','readme.md','cargo.toml','go.mod','.env.example','.dockerignore','.gitmodules') or is_deployment_file(path):
                selected.append(path)
        deployment_dirs={str(PurePosixPath(p).parent) for p in paths if is_deployment_file(p)}
        def selected_priority(path):
            name=PurePosixPath(path).name.lower()
            if name=='.gitmodules': rank=0
            elif is_deployment_file(path) and not path.startswith(('.devcontainer/', '.github/')): rank=1
            elif name=='readme.md' and str(PurePosixPath(path).parent) in deployment_dirs: rank=2
            elif '/' not in path: rank=3
            else: rank=4
            return rank, path.count('/'), len(path), path
        selected.sort(key=selected_priority)
        cache={}
        def read_file(path):
            if path not in cache: cache[path]=self.file(path,sha)
            return cache[path]
        files=[]; size=0
        for path in selected[:18]:
            try:
                contents=read_file(path)
            except (ValueError,UnicodeDecodeError): continue
            contents=redact(contents)[:4000 if PurePosixPath(path).name.lower()=='readme.md' else 6000]
            if size+len(contents)>18000: continue
            files.append({'path':path,'contents':contents}); size+=len(contents)
        links=inspect_links(self,tree)
        blockers=[f"Source link {link['path']} is {link['status']}; use propose_source_repair for a reviewed source change, or review repository-managed deployment files." for link in links if link['status']!='safe']
        submodules=[dict(path=x['path'],commit=x['sha']) for x in tree.get('tree',[]) if x.get('mode')=='160000']
        local_policy=inspect_source(paths,read_file,tree.get('truncated',False))
        return dict(repo=self.repo,branch=branch,commit=sha,paths=paths,files=files,
                    local_policy=local_policy, persistence=persistence.review(files),
                    truncated=tree.get('truncated',False), submodules=submodules,
                    source_guidance=('Read .gitmodules and deployment README before building. Gitlinks pin separate repositories; '
                        'a normal clone does not populate them. Review submodule URLs and authentication, then configure '
                        'the existing Pre Deploy hook with git submodule update --init --recursive if required. '
                        'Do not generate replacement dependency files or assume the parent Git token applies to every submodule.' if submodules else ''),
                    symlinks=links,script_blockers=blockers,deployment_candidates=deployment_candidates(paths))

    def commit(self,branch,expected,files,message,allow_bind_mounts=False):
        validate_files(files,allow_bind_mounts=allow_bind_mounts)
        if self.head(branch)!=expected: raise ValueError('Repository changed since review. Inspect and review the new version.')
        parent=self.request('git/commits/'+expected)
        tree=self.request('git/trees',dict(base_tree=parent['tree']['sha'],tree=[
            dict(path=f['path'],mode='100644',type='blob',content=f['contents']) for f in files]))
        commit=self.request('git/commits',dict(message=message,tree=tree['sha'],parents=[expected]))
        # Never force-push. A concurrent branch update is rejected by GitHub.
        self.request('git/refs/heads/'+quote(branch,safe=''),dict(sha=commit['sha'],force=False),'PATCH')
        return commit['sha']
