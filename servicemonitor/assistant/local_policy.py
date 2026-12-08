"""Fail-closed, bounded evidence checks for assistant on-premises preparation."""
import ipaddress
import re
from pathlib import PurePosixPath
from urllib.parse import urlsplit

VERSION = 1
MAX_FILES = 40
MAX_BYTES = 320000
SKIP = {'node_modules', 'vendor', 'dist', 'build', 'target', 'tests', 'test', '__tests__', 'fixtures', 'docs', '.github', '.devcontainer', 'l10n'}
EXTENSIONS = {'.py', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.go', '.rs', '.php', '.rb', '.java', '.cs', '.yaml', '.yml', '.toml', '.json'}
PROVIDERS = [
    ('Supabase', 'database/auth/storage', r'\bsupabase(?:[-_/]|\b)|SUPABASE_'),
    ('Firebase / Firestore', 'database/auth/storage', r'\bfirebase(?:[-_/]|\b)|\bfirestore\b|FIREBASE_'),
    ('Neon / PlanetScale / Turso', 'database', r'@neondatabase/|@planetscale/|\blibsql-client\b|\bTURSO_|\bNEON_|\bPLANETSCALE_'),
    ('DynamoDB / Cosmos DB', 'database', r'client-dynamodb|\bdynamodb\b|azure[./-]cosmos|COSMOS_'),
    ('Upstash / hosted queues', 'cache/queue', r'@upstash/|UPSTASH_|client-sqs|QSTASH_|cloud-tasks|google[./-]cloud[./-]pubsub'),
    ('Cloud object storage', 'object storage', r'client-s3|google[./-]cloud[./-]storage|azure[./-]storage[./-]blob|CLOUDFLARE_R2|AWS_S3_|S3_BUCKET'),
    ('Hosted identity', 'authentication', r'@clerk/|\bclerk-sdk\b|CLERK_|\bauth0\b|AUTH0_|amazon-cognito|COGNITO_'),
    ('Hosted search / vector DB', 'search/vector', r'\bpinecone\b|PINECONE_|\balgoliasearch\b|ALGOLIA_|ZILLIZ_'),
    ('Hosted inference', 'inference', r'api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY'),
]
DOMAINS = re.compile(r'(?i)\b(?:[a-z0-9-]+\.)*(?:supabase\.(?:co|com)|firebaseio\.com|firestore\.googleapis\.com|neon\.tech|psdb\.cloud|turso\.io|mongodb\.net|upstash\.io|rds\.amazonaws\.com|dynamodb\.[a-z0-9-]+\.amazonaws\.com|s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com|storage\.googleapis\.com|blob\.core\.windows\.net|documents\.azure\.com|r2\.cloudflarestorage\.com|auth0\.com|clerk\.accounts\.dev|pinecone\.io|zillizcloud\.com|cloud\.qdrant\.io|weaviate\.network)\b')
ENDPOINT = re.compile(r'(?im)\b((?:[A-Z][A-Z_0-9]*_)?(?:DATABASE_URL|DATABASE_HOST|DB_URL|DB_HOST|DB_URI|PGHOST|POSTGRES_HOST|REDIS_URL|MONGO(?:DB)?_(?:URI|URL)|SUPABASE_URL|STORAGE_ENDPOINT|S3_ENDPOINT|AUTH_ISSUER|QUEUE_URL))[\"\x27]?\s*[=:]\s*[\"\x27]?([^\s\"\x27,}]+)')


def candidates(paths):
    out = []
    for path in paths:
        p = PurePosixPath(path)
        if p.name in ('package-lock.json', 'pnpm-lock.yaml', 'composer.lock', 'Cargo.lock'): continue
        if set(p.parts) & SKIP or p.name.endswith(('.lock', '.min.js', '.d.ts')): continue
        if p.name.startswith('.env') and p.name != '.env.example': continue
        if p.suffix in EXTENSIONS or p.name in ('requirements.txt', 'go.mod', 'Gemfile', '.env.example') or p.name.startswith('Dockerfile'):
            out.append(path)
    def priority(path):
        name = PurePosixPath(path).name
        return (0 if name in ('package.json', 'requirements.txt', 'pyproject.toml', 'composer.json', 'go.mod', 'Gemfile', '.env.example') or 'compose' in name else
                1 if re.search(r'(?i)supabase|firebase|database|storage|auth|config|client|settings', path) else 2,
                path.count('/'), len(path), path)
    return sorted(out, key=priority)


def local_host(value):
    host = None
    try:
        host = urlsplit(value if '://' in value else '//'+value).hostname
        if not host: return False
        if host in ('localhost', 'host.docker.internal') or '.' not in host and ':' not in host: return True
        address = ipaddress.ip_address(host)
        return address.is_loopback or any(address in network for network in (
            ipaddress.ip_network('10.0.0.0/8'), ipaddress.ip_network('172.16.0.0/12'),
            ipaddress.ip_network('192.168.0.0/16'), ipaddress.ip_network('fc00::/7')) if address.version == network.version)
    except ValueError:
        return bool(host and host.endswith(('.internal', '.lan', '.local')))


def scan_files(files):
    findings = []
    for file in files:
        path, text = file['path'], file['contents']
        # Documentation alone is not a runtime cloud dependency.
        if PurePosixPath(path).suffix.lower() in ('.md', '.rst', '.txt') and PurePosixPath(path).name != 'requirements.txt': continue
        for provider, category, pattern in PROVIDERS:
            match = re.search(pattern, text, re.I)
            if match:
                findings.append(dict(path=path, line=text.count('\n', 0, match.start())+1,
                                     provider=provider, category=category, kind='dependency_review'))
        match = DOMAINS.search(text)
        if match:
            findings.append(dict(path=path, line=text.count('\n', 0, match.start())+1,
                                 provider='Hosted service endpoint', category='runtime service', kind='cloud_endpoint'))
        for match in ENDPOINT.finditer(text):
            value = match[2]
            if value.startswith(('$', '${')): continue
            if not local_host(value):
                findings.append(dict(path=path, line=text.count('\n', 0, match.start())+1,
                                     provider=match[1].upper(), category='runtime endpoint', kind='nonlocal_endpoint'))
    # Never include source lines, URLs, query strings or credential values.
    return findings


def report(findings, *, checked=0, omitted=0, unreadable=0, truncated=False):
    status = 'blocked' if any(f['kind'] in ('cloud_endpoint', 'nonlocal_endpoint') for f in findings) else (
        'review_required' if findings or omitted or unreadable or truncated else 'pass')
    return dict(version=VERSION, status=status, findings=findings[:40], finding_count=len(findings),
                checked_files=checked, omitted_files=omitted, unreadable_files=unreadable, tree_truncated=truncated,
                scope='Bounded static dependency check; passing is not proof of network isolation or runtime acceptance.')


def inspect_source(paths, read_file, truncated=False, previous=None):
    selected = candidates(paths)
    previous=previous or {}
    offset=previous.get('cursor',0)
    findings=list(previous.get('findings',[])); checked=previous.get('checked_files',0)
    unreadable=previous.get('unreadable_files',0); size=0; cursor=offset
    for path in selected[offset:offset+MAX_FILES]:
        cursor += 1
        try: contents = read_file(path)
        except (ValueError, UnicodeDecodeError):
            unreadable += 1; continue
        size += len(contents.encode())
        if size > MAX_BYTES:
            unreadable += 1; break
        findings.extend(scan_files([dict(path=path, contents=contents)])); checked += 1
    return dict(report(findings, checked=checked, omitted=max(0, len(selected)-cursor),
                       unreadable=unreadable, truncated=truncated), cursor=cursor)


def enforce(inspection, files=(), environment=''):
    baseline = inspection.get('local_policy') or {}
    if baseline.get('version') != VERSION or baseline.get('status') != 'pass':
        return baseline if baseline.get('version') == VERSION else report([], unreadable=1)
    findings = scan_files([*files, dict(path='deployment.environment', contents=environment)])
    return report(findings, checked=len(files)+bool(environment))


def handoff(inspection, evidence):
    source = '\n'.join(f"- {key}: {inspection[key]}" for key in ('repo', 'branch', 'commit') if inspection.get(key))
    findings = '\n'.join(f"- {f['path']}:{f['line']} — {f['provider']} ({f['category']}; {f['kind']})" for f in evidence.get('findings', []))
    return f'''請修改此專案，使核心功能與持久化資料完全由地端服務提供。先讀實際程式碼，保留既有功能與資料；不要只改連線字串或把雲端 SDK 藏在容器內。
來源：
{source}
檢查證據（不得把 SDK 線索直接當成已確認的必要依賴）：
{findings or '- 檢查證據不足，先補齊依賴與部署設定檢查。'}
檢查範圍：已讀 {evidence.get('checked_files',0)}，省略 {evidence.get('omitted_files',0)}，無法讀取 {evidence.get('unreadable_files',0)}；不要把未檢查項目說成通過。

1. 盤點核心資料庫、使用者／權限、物件檔案、cache/session、queue/jobs、realtime、搜尋／向量索引、必要推論與外部 API。區分必要依賴、預設停用的可選功能、測試及文件範例；每項提供程式路徑、使用位置及地端替代方式。無法確認的項目先提出問題。
2. 將 Supabase／Neon／PlanetScale／Turso／Firebase／Atlas 等託管資料服務改為適合此專案的地端資料庫，例如 PostgreSQL；不得把不同資料模型直接硬換。若使用 Supabase/Firebase 的 Auth、RLS、Storage、Realtime 或 Functions，必須逐項保留權限與功能，可採完整自架相應服務或明確重寫，而非只修改 DATABASE_URL。僅保留 SDK 或改成自訂網域不代表完成地端化。
3. 雲端物件儲存改為地端持久化目錄或相容的自架服務；cache／queue／search／vector／identity 使用可地端部署的實作。必要推論與 API 也必須有地端替代；可選雲端整合須預設停用，斷網不影響核心功能。不要暗中改變模型行為或驗證方式。
4. 明確提供 Docker Compose 中的地端服務、Dockerfile、healthcheck、內部 DNS、環境變數範本、資料 volumes、背景工作、備份還原與啟動順序。資料庫與內部服務不公開 port。不得提交密碼、token、真實資料或新增第三方資料傳輸。
5. 資料移轉需獨立備份／匯入／驗證／回復計畫，保留 schema、ID、ACL/RLS、索引與檔案對應。不得自動清空現有資料庫、執行破壞性 migration、重設密碼或傳送現有資料到其他雲端；這些需要另行審核。
6. 補上 migration／權限／核心 CRUD／上下載或工作佇列的測試；在建置完成、封鎖執行期對外網路時，驗證啟動、登入、讀寫、重啟後持久性與必要背景功能。報告實際測試及仍未證實項目。建置下載套件與使用者入口的反向代理不等於雲端資料庫依賴。
7. 回傳變更檔案、依賴盤點、部署與一次性初始化方式、相容性差異及剩餘限制。提交並推送到上述分支後再重新檢查；未完成地端化不得宣稱可部署。'''
