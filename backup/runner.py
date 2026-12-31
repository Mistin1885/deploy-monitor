"""Single-host Backup UI agent. Only a private Unix socket, never a shell API."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from urllib.parse import quote
import xml.etree.ElementTree as ET

import backup

ROOT = Path(__file__).resolve().parent
STATE = Path("/var/lib/dm-backup-ui")
# Optional dedicated volume, chosen only by the local system administrator.
RESTORE_MOUNT = os.environ.get("DM_RESTORE_MOUNT", "")
SOCKET = Path("/run/dm-backup-ui/control.sock")
LOCK = threading.RLock()
PERIODS = (0, 4, 6, 12, 24, 168)


class Invalid(Exception):
    pass


def require(ok, msg):
    if not ok:
        raise Invalid(msg)


def store(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data))
    tmp.replace(path)


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def connection(req):
    # Allow only account-scoped R2 HTTPS URLs. Never accept raw commands or host paths.
    keys = ("account", "bucket", "prefix", "access", "secret", "password")
    cfg = {key: req.get(key, "") for key in keys}
    require(all(isinstance(v, str) and len(v) <= 512 and not re.search(r"[\x00-\x1f]", v)
                for v in cfg.values()), "Invalid credential format.")
    require(re.fullmatch("[0-9a-f]{32}", cfg["account"]), "Enter the 32-character R2 account ID.")
    require(re.fullmatch("[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", cfg["bucket"]), "Invalid bucket name.")
    cfg["prefix"] = cfg["prefix"].strip("/")
    require(not cfg["prefix"] or all(re.fullmatch("[a-zA-Z0-9_.-]+", s) and s not in (".","..")
            for s in cfg["prefix"].split("/")), "Invalid repository folder.")
    require(all(cfg[k].strip() for k in ("access", "secret")), "Enter both R2 S3 keys.")
    if req["op"] != "test":
        require(cfg["password"].strip(), "Enter the Restic repository password.")
    if req["op"] == "init":
        require(len(cfg["password"]) >= 16, "New repository passwords need at least 16 characters.")
    return cfg


def repo(conn):
    return ("s3:https://"+conn["account"]+".r2.cloudflarestorage.com/"+conn["bucket"]+
            ("/"+conn["prefix"] if conn["prefix"] else ""))


def probe(conn):
    """Read one bounded ListObjectsV2 page. Never infer emptiness from a failed request."""
    prefix = conn["prefix"] + "/" if conn["prefix"] else ""
    url = (f'https://{conn["account"]}.r2.cloudflarestorage.com/{conn["bucket"]}'
           f'?delimiter=%2F&list-type=2&max-keys=100&prefix={quote(prefix, safe="")}')
    # curl reads credentials only from stdin, never argv. Do not follow redirects.
    require(all(re.fullmatch(r"[a-zA-Z0-9_+=./-]+", conn[k]) for k in ("access", "secret")),
            "Check the R2 Access Key ID and Secret Access Key.")
    credentials = f'user = "{conn["access"]}:{conn["secret"]}"\n'
    try:
        response = subprocess.run(
            ["curl", "-q", "--silent", "--aws-sigv4", "aws:amz:auto:s3",
             "--config", "-", "--connect-timeout", "5", "--max-time", "15",
             "--max-filesize", "1048576", "--write-out", "%{http_code}", url],
            input=credentials.encode(), capture_output=True, timeout=20)
    except FileNotFoundError:
        raise Invalid("Install curl with AWS SigV4 support on the agent host.") from None
    except subprocess.TimeoutExpired:
        raise Invalid("R2 connection timed out. Check host networking.") from None
    require(response.returncode == 0, "Cannot reach R2. Check the account, network, TLS and host curl version.")
    body, status = response.stdout[:-3], response.stdout[-3:]
    if status == b"404":
        raise Invalid("Bucket not found. Check the account ID and bucket name in Cloudflare.")
    if status in (b"401", b"403"):
        raise Invalid("R2 denied access. Check the account, S3 keys, bucket permissions and host clock.")
    require(status == b"200", "R2 could not list this folder. Check the account and bucket.")
    try:
        root = ET.fromstring(body)
    except ET.ParseError:
        raise Invalid("Invalid listing from R2. Cannot verify the folder.") from None
    require(root.tag.split("}")[-1] == "ListBucketResult"
            and root.findtext("{*}Name") == conn["bucket"]
            and root.findtext("{*}Prefix", "") == prefix,
            "Unexpected R2 listing. Cannot verify the folder.")
    keys = {item.text for item in root.findall("{*}Contents/{*}Key")}
    folders = {item.text for item in root.findall("{*}CommonPrefixes/{*}Prefix")}
    if prefix+"config" in keys and prefix+"keys/" in folders:
        return "existing"
    if not keys and not folders and root.findtext("{*}KeyCount") == "0" and root.findtext("{*}IsTruncated") == "false":
        return "empty"
    return "occupied"


def command(conn, args, cfg=None):
    with tempfile.TemporaryDirectory(dir=STATE) as td:
        key = Path(td)/"secret"
        key.write_text(conn["password"])
        env = dict(os.environ, AWS_ACCESS_KEY_ID=conn["access"], AWS_SECRET_ACCESS_KEY=conn["secret"],
                   AWS_DEFAULT_REGION="auto", RESTIC_PASSWORD_FILE=str(key), RESTIC_CACHE_DIR=str(STATE/"cache"))
        cmd = ["restic", "-r", repo(conn), *args]
        if cfg:
            file = Path(td)/"config.json"
            store(file, cfg)
            cmd = [sys.executable, str(ROOT/"backup.py"), *args, "-c", str(file)]
        result = subprocess.run(cmd, env=env, capture_output=True, stdin=subprocess.DEVNULL, timeout=43200)
        if result.returncode:
            if cfg and b"Backup failed: Database mount conflict" in result.stderr:
                raise Invalid("Database mount conflict. Check for competing containers or different data directories.")
            if cfg and b"Backup failed: DB unavailable:" in result.stderr:
                # Expose only known project/service names, never arbitrary command output.
                for rule in cfg["mounts"]:
                    project, service = rule["mount"][:2]
                    name = f"{project}/{service}"
                    if f"Backup failed: DB unavailable: {name}".encode() in result.stderr.splitlines():
                        raise Invalid(f"Database not running: {name}. Check the service or review the backup scope.")
                raise Invalid("A selected database is not running. Refresh the backup scope.")
            error = result.stderr.lower()
            for pattern, reason in [(b"wrong password", "Check the original Restic password."),
                                    (b"access denied", "Check R2 bucket and object permissions."),
                                    (b"is there a repository", "No repository found. Check the bucket and folder."),
                                    (b"mount drift", "Mounts changed. Review and save the scope again."),
                                    (b"low free space", "Insufficient local disk space."),
                                    (b"already initialized", "Already initialized. Use existing backup repository."),
                                    (b"locked", "Repository locked. Wait for the other operation.")]:
                if pattern in error:
                    raise Invalid(reason)
            raise Invalid(f"Command failed ({result.returncode}). Check credentials, repository, host paths and database access.")
        return result.stdout


def snapshots(conn):
    rows = json.loads(command(conn, ["snapshots","--json"])) or []
    return sorted([dict(id=r["id"], host=r.get("hostname",""), time=r["time"],
                        tags=r.get("tags") or [], paths=r.get("paths") or [])
                   for r in rows if re.fullmatch("[0-9a-f]{64}", r["id"])
                   and not any(t.endswith("-pending") for t in r.get("tags") or [])],
                  key=lambda row: row["time"], reverse=True)


def restore_target(conn, sid):
    parent = STATE
    if RESTORE_MOUNT:
        parent = Path(RESTORE_MOUNT)
        require(parent.is_absolute() and parent.resolve() == parent and parent.is_mount()
                and parent != Path("/") and parent.stat().st_uid == os.getuid()
                and parent.stat().st_mode & 0o022 == 0, "Check the dedicated restore mount.")
    stats = json.loads(command(conn, ["stats", "--mode", "restore-size", "--json", sid]))
    size = stats["total_size"]
    require(isinstance(size, int) and size >= 0 and shutil.disk_usage(parent).free > size + 5 * 1024**3,
            "Insufficient free space for the uncompressed snapshot and 5 GiB reserve.")
    directory = parent/"restores"
    directory.mkdir(mode=0o700, exist_ok=True)
    require(directory.resolve() == directory and directory.stat().st_uid == os.getuid()
            and directory.stat().st_mode & 0o077 == 0, "Restore directory must be private.")
    target = directory/uuid.uuid4().hex
    target.mkdir(mode=0o700)
    return target


def source_rows(cfg):
    """One checkbox per physical source within a project, including shared volumes."""
    rows = []
    for project in cfg["projects"]:
        profile = cfg["platforms"].get(project, {})
        entries = {}

        def entry(path):
            return entries.setdefault(path, dict(id=fingerprint([project, path]), path=path,
                                                 methods=[], mounts=[]))

        for path in profile.get("files", []):
            entry(path)["methods"].append("config")
        for rule in cfg["mounts"]:
            owner, svc, dest, src, kind, volume, rw = rule["mount"]
            if project != owner or rule["method"] == "skip":
                continue
            source = entry(src)
            if rule["method"] not in source["methods"]:
                source["methods"].append(rule["method"])
            source["mounts"].append(dict(service=svc, dest=dest, kind=kind, volume=volume, rw=rw))
        sources = list(entries.values())
        for source in sources:
            source["blocked"] = "review" in source["methods"]
        rows.append(dict(name=project, kind=profile.get("profile","Project"),
                         entries=sources, sources=list(entries),
                         blocked=not any(not s["blocked"] for s in sources)))
    return rows


def discover():
    items = backup.containers()
    cfg = backup.template(items, json.loads((ROOT/"rules.json").read_text()))
    return items, cfg, source_rows(cfg)


def select_sources(req, cfg, rows, selected):
    enabled = req.get("source_ids")
    chosen = [row for row in rows if row["name"] in selected]
    valid = {s["id"] for row in chosen for s in row["entries"] if not s["blocked"]}
    if enabled is None:  # Older clients can only request complete projects.
        enabled = list(valid)
    require(isinstance(enabled, list) and all(isinstance(k, str) for k in enabled)
            and set(enabled) <= valid, "Invalid source. Refresh the scope.")
    enabled = set(enabled)
    excluded = []
    for row in chosen:
        project = row["name"]
        require(any(s["id"] in enabled for s in row["entries"]), "Empty project selection.")
        paths = [s["path"] for s in row["entries"] if s["id"] not in enabled]
        excluded.extend(paths)
        if project in cfg["platforms"]:
            cfg["platforms"][project]["excluded_files"] = [
                p for p in cfg["platforms"][project]["files"] if p in paths]
        for rule in cfg["mounts"]:
            if rule["mount"][0] == project and rule["mount"][3] in paths:
                rule["excluded"] = True
    require(not excluded or req.get("accept_partial") is True,
            "Confirm the recovery risk for excluded sources.")
    cfg["source_ids"] = sorted(enabled)
    cfg["excluded_paths"] = sorted(set(excluded))


def policy(req):
    items, cfg, rows = discover()
    require(fingerprint(cfg) == req.get("inventory"), "Inventory changed. Refresh and review the scope.")
    selected = req.get("projects")
    require(isinstance(selected, list) and selected and set(selected) <= {r["name"] for r in rows if not r["blocked"]},
            "Select at least one valid project.")
    select_sources(req, cfg, rows, selected)
    interval = req.get("hours")
    require(type(interval) is int and interval in PERIODS, "Invalid schedule.")
    keep = req.get("keep", {})
    require(all(type(keep.get(k)) is int and 0 <= keep[k] <= 365 for k in ("daily","weekly","monthly")),
            "Use retention counts from 0 to 365.")
    # CLI defaults include a local repository. UI policies never own a destination.
    cfg.pop("repository", None)
    cfg.update(projects=sorted(set(selected)), approved=True, work=str(STATE/"work"))
    for k in ("daily","weekly","monthly"):
        cfg["retention"][k] = keep[k]
    try:
        files, sqlite, _, manifest = backup.plan(cfg, items, for_policy=True)
    except ValueError as error:
        raise Invalid(str(error)) from error
    # A parent bind mount may include an excluded project's data.
    excluded = [(Path(r["mount"][3]), r["method"]) for r in cfg["mounts"] if r["mount"][0] not in selected
                and r["method"] != "skip" and r["mount"][3]]
    # Never include runner credentials or recovered data in this policy.
    db_paths = {Path(m["mount"][3]): m["method"] for m in manifest if m["method"] in ("mongo", "postgres")}
    for p in files + sqlite + list(db_paths):
        require(not (RESTORE_MOUNT and backup.overlap(p, Path(RESTORE_MOUNT)))
                and not backup.overlap(p, STATE) and not any(
                    backup.overlap(p, other) and not (p == other and db_paths.get(p) == method)
                    for other, method in excluded),
                "Overlapping paths. Review shared mounts and excluded projects.")
    return cfg, interval


class Runner:
    def __init__(self):
        self.path = STATE/"settings.json"
        self.data = json.loads(self.path.read_text()) if self.path.exists() else {}
        self.rows = []
        self.busy = False
        if self.data.get("job", {}).get("status") == "Running":
            self.finish("Interrupted", "Failed", "Agent restarted. Check the repository.")

    def save(self):
        store(self.path, self.data)

    def finish(self, op, status, message):
        with LOCK:
            self.data["job"] = dict(op=op, status=status, message=message, time=int(time.time()))
            self.data["history"] = ([self.data["job"]]+self.data.get("history", []))[:15]
            self.busy = False
            self.save()

    def status(self):
        conn = self.data.get("connection", {})
        cfg = self.data.get("policy", {})
        return dict(local_policy=True, connection_test=True, source_ids=cfg.get("source_ids"), target={k:conn[k] for k in ("account","bucket","prefix") if k in conn},
                    hours=self.data.get("hours",0), due=self.data.get("due",0),
                    keep=cfg.get("retention",{}), projects=cfg.get("projects",[]), busy=self.busy,
                    job=self.data.get("job"), history=self.data.get("history",[]),
                    revision=self.data.get("revision",""), snapshots=self.rows,
                    restore_root=str((Path(RESTORE_MOUNT) if RESTORE_MOUNT else STATE)/"restores"),
                    restic=bool(shutil.which("restic")))

    def dispatch(self, req):
        op = req["op"]
        if op == "test":
            return dict(folder=probe(connection(req)))
        if op == "discover":
            _, cfg, rows = discover()
            return dict(rows=rows, inventory=fingerprint(cfg), source_selection=True)
        with LOCK:
            if op == "status":
                return self.status()
            # The installer holds an exclusive directory lock through restart.
            # Publish Running before releasing it, so the installer sees active jobs.
            fd = os.open(STATE, os.O_RDONLY | os.O_DIRECTORY)
            try:
                try:
                    fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
                except BlockingIOError:
                    if op == "scheduled":
                        return self.status()
                    raise Invalid("Backup Agent is updating. Retry shortly.") from None
                return self._dispatch_locked(req, op)
            finally:
                os.close(fd)

    def _dispatch_locked(self, req, op):
        require(not self.busy, "Another job is running.")
        require(req.get("revision") == self.data.get("revision",""), "Settings changed. Refresh first.")
        require(op in ("init","connect","scope","run","check","list","restore","scheduled"), "Invalid operation.")
        conn = self.data.get("connection")
        if op == "scope":
            cfg, hours = policy(req)
            self.data.update(policy=cfg, hours=hours, revision=uuid.uuid4().hex,
                             due=int(time.time())+hours*3600 if conn and hours else 0)
            self.save()
            return self.status()
        if op in ("connect","init"):
            conn = connection(req)
        require(conn, "Connect a repository first.")
        if op in ("run","scheduled"):
            require(self.data.get("policy"), "Save the scope first.")
        if op == "scheduled":
            require(self.data.get("due") and time.time() >= self.data["due"], "Not due.")
            self.data["due"] = int(time.time()) + self.data["hours"]*3600
        if op == "restore":
            require(any(r["id"] == req.get("id") for r in self.rows), "Refresh snapshots and select again.")
        self.busy = True
        self.data["job"] = dict(op=op, status="Running", time=int(time.time()), message="Job started")
        self.save()
        threading.Thread(target=self.job, args=(op,conn,req.get("id")), daemon=True).start()
        return self.status()

    def job(self, op, conn, sid):
        try:
            message = "Completed"
            if op == "init":
                require(probe(conn) == "empty",
                        "Folder is not empty. Use an existing backup repository or choose a new folder.")
                command(conn, ["init","--repository-version","2"])
            if op in ("connect","list","init"):
                rows = snapshots(conn)
                with LOCK:
                    if op != "list":
                        previous = self.data.get("connection")
                        # Changing credentials for the same location keeps the next run.
                        # Never start uploads or prune on a newly connected target.
                        if op == "init" or not previous or repo(previous) != repo(conn):
                            self.data["due"] = 0
                        self.data.get("policy", {}).pop("repository", None)
                        self.data.update(connection=conn, revision=uuid.uuid4().hex)
                    self.rows = rows
                message = f"Connected · {len(rows)} snapshots"
            elif op == "check":
                command(conn, ["check"])
                message = "Repository structure checked"
            elif op == "restore":
                require(any(r["id"] == sid for r in snapshots(conn)), "Snapshot unavailable.")
                target = restore_target(conn, sid)
                command(conn, ["restore",sid,"--target",str(target),"--verify"])
                message = "Verified restore · "+str(target)
            else:
                # Override any repository stored by an older agent, even before re-saving.
                config = dict(self.data["policy"], repository=repo(conn))
                command(conn, [op]+(["--prune"] if op == "scheduled" else []), config)
                try:
                    self.rows = snapshots(conn)
                    message = "Snapshot saved"
                except Exception:
                    message = "Snapshot saved. Refresh snapshots to retry listing."
            self.finish(op, "Succeeded", message)
        except Invalid as e:
            self.finish(op, "Failed", str(e))
        except Exception:
            self.finish(op, "Failed", "Check Restic installation, free space and runner permissions.")

    def tick(self):
        with LOCK:
            if (not self.busy and self.data.get("connection") and self.data.get("policy")
                    and self.data.get("hours") and self.data.get("due") and self.data["due"] <= time.time()):
                self.dispatch(dict(op="scheduled", revision=self.data["revision"]))


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(35)
        try:
            request = json.loads(self.rfile.readline(65536))
            result = self.server.runner.dispatch(request)
        except Invalid as error:
            result = {"error": str(error)}
        except Exception:
            result = {"error":"Check host Docker access, mount rules and required platform files."}
        self.wfile.write(json.dumps(result).encode())


class Server(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True

    def service_actions(self):
        self.runner.tick()


if __name__ == "__main__":
    os.umask(0o077)
    os.environ["DM_DOCKER_SOCKET"] = os.environ.get("DM_DOCKER_SOCKET","/var/run/docker.sock")
    STATE.mkdir(mode=0o700, exist_ok=True)
    SOCKET.parent.mkdir(mode=0o700, exist_ok=True)
    SOCKET.unlink(missing_ok=True)
    with Server(str(SOCKET), Handler) as server:
        server.runner = Runner()
        server.serve_forever(2)
