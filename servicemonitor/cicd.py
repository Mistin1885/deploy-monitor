#!/usr/bin/env python3
"""Local CI/CD with conservative cleanup and an explicitly started host runner.

No network listener, arbitrary command requests, credential printing, volume
pruning, or automatic Git operations. All deployments build this checkout.
"""
import argparse
import ast
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time
import uuid

D = Path(__file__).resolve().parent
REPO = D.parent
STATE = D / ".cicd"
GIB = 1024 ** 3
ORIGINS = {
    "git@github.com:Mistin1885/deploy-monitor.git",
    "https://github.com/Mistin1885/deploy-monitor.git",
    "https://github.com/Mistin1885/deploy-monitor",
}
COMPOSE = ["docker", "compose", "--project-name", "servicemonitor-komodo",
           "--project-directory", str(D), "--env-file", str(D / ".env"),
           "-f", str(D / "compose.yaml")]
def cleanup_commands(min_free_gb=40):
    return [
        ["docker", "buildx", "prune", "--builder", "default", "--force",
         "--max-used-space", str(20 * GIB), "--min-free-space", str(min_free_gb * GIB)],
        ["docker", "image", "prune", "--force"],
    ]


SAFE_CLEANUP = cleanup_commands()


def capture(args):
    return subprocess.check_output(args, cwd=REPO, text=True).strip()


def private_dir(path):
    if path.is_symlink():
        raise RuntimeError(f"Refusing symlink directory: {path}")
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.chmod(0o700)
    return path


def write_json(path, data):
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as stream:
        json.dump(data, stream, ensure_ascii=False, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(tmp, path)


@contextlib.contextmanager
def lock(name, *, wait=False):
    private_dir(STATE)
    fd = os.open(STATE / name, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            raise RuntimeError(f"Another CI/CD process holds {name}; no action taken") from None
        yield
    finally:
        os.close(fd)


def source():
    top = capture(["git", "rev-parse", "--show-toplevel"])
    if Path(top).resolve() != REPO or capture(["git", "remote", "get-url", "origin"]) not in ORIGINS:
        raise RuntimeError("Expected the deploy-monitor fork; refusing another source")
    revision = capture(["git", "rev-parse", "HEAD"])
    if capture(["git", "status", "--porcelain"]):
        revision += "-dirty"
    digest = hashlib.sha256()
    files = capture(["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"]).split("\0")
    for name in sorted(set(files) - {""}):
        path = REPO / name
        digest.update(name.encode() + b"\0")
        if path.is_symlink():
            digest.update(b"link:" + os.readlink(path).encode())
        elif path.is_file():
            digest.update(str(path.stat().st_mode & 0o777).encode() + b"\0")
            with path.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
        else:
            digest.update(b"deleted")
        digest.update(b"\0")
    return {"revision": revision, "sha256": digest.hexdigest()}


class Pipeline:
    def __init__(self, run_id, expected, min_free_gb=40, reserve_gb=5):
        self.run_id, self.expected = run_id, expected
        self.min_free, self.reserve = min_free_gb * GIB, reserve_gb * GIB
        self.run_dir = private_dir(private_dir(STATE / "runs") / run_id)
        self.status = {"id": run_id, "source": expected, "phase": "starting", "result": "running",
                       "started_at": dt.datetime.now(dt.timezone.utc).isoformat()}
        self.env = {**os.environ, "SOURCE_REVISION": expected["revision"]}
        self.disk_paths = [REPO]
        self.log = None

    def record(self, phase, **extra):
        self.status.update(phase=phase, **extra)
        write_json(self.run_dir / "status.json", self.status)
        write_json(STATE / "latest.json", self.status)
        self.say(f"[{phase}] {extra.get('error', '')}")

    def say(self, message):
        print(message, flush=True)
        if self.log:
            self.log.write(message + "\n")
            self.log.flush()

    def check_disk(self, required):
        for path in self.disk_paths:
            free = shutil.disk_usage(path).free
            if free < required:
                raise RuntimeError(f"Insufficient space on {path}: {free / GIB:.1f} GiB free; {required / GIB:.0f} GiB required")

    def command(self, args, monitor=False, monitor_source=False):
        self.say("Running: " + " ".join(args))
        child = subprocess.Popen(args, cwd=REPO, env=self.env, stdout=self.log,
                                 stderr=subprocess.STDOUT, start_new_session=True)
        next_source_check = 0
        try:
            while child.poll() is None:
                if monitor:
                    self.check_disk(self.reserve)
                if monitor_source and time.monotonic() >= next_source_check:
                    if source() != self.expected:
                        raise RuntimeError("Checkout changed during build; cancelling stale build")
                    next_source_check = time.monotonic() + 10
                try:
                    child.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    pass
            if child.returncode:
                raise RuntimeError(f"Command failed (exit {child.returncode}): {' '.join(args)}; see {self.run_dir / 'run.log'}")
        except BaseException:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
            raise

    def install_backup_agent(self):
        # Pipeline.command creates a new session and redirects stderr. Keep the
        # controlling terminal here so sudo can prompt without logging credentials.
        command = ["bash", str(REPO / "backup" / "install-ui.sh")]
        if os.geteuid() != 0:
            command = ["sudo", *([] if sys.stdin.isatty() else ["-n"]), "--", *command]
        self.say("Installing and restarting dm-backup-ui.service on this host")
        if subprocess.run(command, cwd=REPO).returncode:
            raise RuntimeError("Backup Agent installation or readiness check failed. "
                               "Check sudo access and agent output before retrying deploy.")

    def execute(self, action, *, manage_agent=False):
        fd = os.open(self.run_dir / "run.log", os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "a", buffering=1) as self.log:
            try:
                self.record("preflight")
                if source() != self.expected:
                    raise RuntimeError("Checkout changed since request; submit a new request")
                # Never prune anything if Docker is unavailable or the source is wrong.
                self.command(["docker", "info", "--format", "{{.ServerVersion}}"])
                endpoint = os.environ.get("DOCKER_HOST") or capture([
                    "docker", "context", "inspect", "--format", '{{.Endpoints.docker.Host}}'])
                if not endpoint.startswith("unix://"):
                    raise RuntimeError("CI/CD cleanup requires a local Unix-socket Docker endpoint")
                if action == "migrate-network":
                    # Fixed implementation and source-versioned plan; no arbitrary host commands.
                    self.record("migrate-network")
                    self.command(["python3", str(D / "network_migration.py"), "--output", str(self.run_dir / "network-migration.json")], monitor_source=True)
                    self.record("complete", result="passed")
                    return 0
                if action == "audit-network":
                    self.record("audit-network")
                    self.command(["python3", str(D / "network_audit.py"), "--output", str(self.run_dir / "network-audit.json")])
                    self.record("complete", result="passed")
                    return 0
                if action == "deploy":
                    self.command(["bash", str(D / "assistant" / "test.sh"), "--prepare-only"])
                root = capture(["docker", "info", "--format", "{{.DockerRootDir}}"])
                if root and Path(root).exists():
                    self.disk_paths.append(Path(root))
                self.command(["docker", "system", "df"])
                self.record("cleanup")
                for args in cleanup_commands(self.min_free // GIB):
                    self.command(args)
                self.command(["docker", "system", "df"])
                if action == "deploy":
                    self.check_disk(self.min_free)
                    self.record("checks")
                    self.command(["git", "diff", "--check"])
                    self.command(["git", "diff", "--cached", "--check"])
                    for script in D.glob("*.sh"):
                        self.command(["bash", "-n", str(script)])
                    for script in D.glob("*.py"):
                        ast.parse(script.read_text(), filename=str(script))
                    self.command(["python3", "-m", "unittest", "discover", "-s", str(D / "tests"), "-p", "test_*.py"])
                    self.command(["bash", str(D / "assistant" / "test.sh")], monitor=True, monitor_source=True)
                    self.command(["python3", str(D / "prepare.py")])
                    # Preflight chooses a private port and writes .env; it never stops another service.
                    self.command(["python3", str(D / "preflight.py")])
                    self.command(COMPOSE + ["config", "--quiet"])
                    if manage_agent:
                        self.command(["bash", "-n", str(REPO / "backup" / "install-ui.sh")])
                        self.command(["python3", "-B", "-m", "unittest", "discover", "-s", str(REPO / "backup")])
                    self.record("build")
                    # Dockerfile runs Rust tests, client/UI type checks, parser tests and production builds.
                    self.command(COMPOSE + ["build"], monitor=True, monitor_source=True)
                    if source() != self.expected:
                        raise RuntimeError("Checkout changed during build; refusing to deploy mixed sources")
                    self.check_disk(self.reserve)
                    if manage_agent:
                        self.record("backup-agent", backup_agent="updating")
                        self.install_backup_agent()
                        self.status["backup_agent"] = "ready"
                        if source() != self.expected:
                            raise RuntimeError("Checkout changed during agent update; refusing mixed deployment")
                        self.check_disk(self.reserve)
                    else:
                        self.status["backup_agent"] = "skipped"
                        self.say("Backup Agent skipped (queued request or --skip-backup-agent).")
                    self.record("deploy")
                    self.command(COMPOSE + ["up", "-d", "--no-build"], monitor=True)
                    self.record("verify")
                    self.command(["python3", str(D / "verify.py")])
                    for service in ("core", "periphery", "assistant"):
                        container = capture(COMPOSE + ["ps", "-q", service])
                        actual = capture(["docker", "inspect", "--format",
                                          '{{index .Config.Labels "org.opencontainers.image.revision"}}', container])
                        if actual != self.expected["revision"]:
                            raise RuntimeError(f"{service} revision mismatch: {actual}")
                self.record("complete", result="passed")
                return 0
            except KeyboardInterrupt:
                self.record(self.status["phase"], result="failed", error="Interrupted")
                raise
            except Exception as error:
                self.record(self.status["phase"], result="failed", error=str(error) or "Interrupted")
                return 1
            finally:
                self.status["finished_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
                write_json(self.run_dir / "status.json", self.status)
                write_json(STATE / "latest.json", self.status)
                self.log = None


def request(action):
    with lock("queue.lock"):
        runner_state = STATE / "runner.json"
        if runner_state.exists() and json.loads(runner_state.read_text()).get("policy_version") != 2:
            raise RuntimeError("Host runner uses the old cleanup policy. Run cicd.local.sh restart-runner on the host once before requesting deployment.")
        pending = STATE / "request.json"
        if pending.exists() or (STATE / "processing.json").exists():
            raise RuntimeError("A request is pending/running; inspect status before submitting another")
        run_id = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ-") + uuid.uuid4().hex[:8]
        payload = {"id": run_id, "action": action, "source": source(), "created": time.time()}
        write_json(pending, payload)
        print(json.dumps({"queued": payload, "note": "Runs only while a user-started host runner is active"}, indent=2))


def validate_request(data):
    if set(data) != {"id", "action", "source", "created"}:
        raise RuntimeError("Invalid request fields")
    if not re.fullmatch(r"\d{8}T\d{6}Z-[a-f0-9]{8}", data["id"]) or data["action"] not in ("deploy", "cleanup", "audit-network", "migrate-network"):
        raise RuntimeError("Invalid request action or ID")
    if not isinstance(data["created"], (int, float)) or not 0 <= time.time() - data["created"] <= 3600:
        raise RuntimeError("Request expired; submit again")
    if data["source"] != source():
        raise RuntimeError("Source changed since request; submit again")


def runner(args):
    loaded_script = Path(__file__).read_bytes()
    with lock("runner.lock"):
        capture(["docker", "info", "--format", "{{.ServerVersion}}"])
        if (STATE / "processing.json").exists():
            raise RuntimeError("Interrupted request found. Review its status/log, then remove .cicd/processing.json before restarting")
        print("Host runner ready. Only this checkout's fixed deploy/cleanup/network-audit/reviewed-migration operations are accepted. Ctrl+C stops it.", flush=True)
        while True:
            # Reload only between jobs. A live build always keeps its original policy.
            # File descriptors are close-on-exec, so the new runner reacquires its lock.
            if Path(__file__).read_bytes() != loaded_script:
                print("Runner code changed; reloading while idle.", flush=True)
                os.execv(sys.executable, [sys.executable, str(Path(__file__).resolve()),
                         "runner", "--min-free-gb", str(args.min_free_gb),
                         "--reserve-gb", str(args.reserve_gb)])
            write_json(STATE / "runner.json", {"pid": os.getpid(), "heartbeat": time.time(), "state": "waiting", "policy_version": 2})
            # Enqueuing briefly holds the queue lock while hashing sources.
            # This is normal contention, not a reason to stop the host runner.
            with lock("queue.lock", wait=True):
                pending, processing = STATE / "request.json", STATE / "processing.json"
                if pending.is_symlink():
                    raise RuntimeError("Refusing symlink request")
                if pending.exists():
                    if pending.stat().st_size > 4096:
                        raise RuntimeError("Request too large")
                    os.replace(pending, processing)
                    data = json.loads(processing.read_text())
                else:
                    data = None
            if data is not None:
                try:
                    validate_request(data)
                    write_json(STATE / "runner.json", {"pid": os.getpid(), "heartbeat": time.time(), "state": "running", "id": data["id"], "policy_version": 2})
                    with lock("deploy.lock"):
                        Pipeline(data["id"], data["source"], args.min_free_gb, args.reserve_gb).execute(data["action"])
                except Exception as error:
                    write_json(STATE / "rejected.json", {"id": data.get("id"), "error": str(error)})
                    print(f"Request rejected: {error}", flush=True)
                finally:
                    processing.unlink()
            time.sleep(2)


def restart_runner(args):
    """Host-only lifecycle action; never stop a deployment or an unrelated PID."""
    capture(["docker", "info", "--format", "{{.ServerVersion}}"])
    with lock("deploy.lock"), lock("queue.lock"):
        if any((STATE / name).exists() for name in ("request.json", "processing.json")):
            raise RuntimeError("A request is pending/running; finish it before restarting the runner")
        state = STATE / "runner.json"
        if state.exists():
            pid = int(json.loads(state.read_text())["pid"])
            process = Path(f"/proc/{pid}")
            if process.exists():
                cmdline = (process / "cmdline").read_bytes().split(b"\0")
                if str(Path(__file__).resolve()).encode() not in cmdline or b"runner" not in cmdline:
                    raise RuntimeError("Recorded PID is not this checkout's runner; refusing to stop it")
                os.kill(pid, signal.SIGTERM)
                for _ in range(100):
                    if not process.exists():
                        break
                    time.sleep(0.1)
                else:
                    raise RuntimeError("Old runner did not exit; no force-kill or new runner started")
        fd = os.open(STATE / "runner.log", os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "a") as log:
            child = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "runner",
                                      "--min-free-gb", str(args.min_free_gb), "--reserve-gb", str(args.reserve_gb)],
                                     cwd=REPO, stdin=subprocess.DEVNULL, stdout=log,
                                     stderr=subprocess.STDOUT, start_new_session=True)
    for _ in range(100):
        if child.poll() is not None:
            raise RuntimeError(f"Runner exited; see {STATE / 'runner.log'}")
        if state.exists():
            status = json.loads(state.read_text())
            if status.get("pid") == child.pid and status.get("policy_version") == 2:
                print(f"Host runner ready (PID {child.pid}), bounded cache policy 2. Logs: {STATE / 'runner.log'}")
                return
        time.sleep(0.1)
    raise RuntimeError(f"Runner startup not yet confirmed; inspect {STATE / 'runner.log'}")


def main():
    os.umask(0o077)
    def terminate(_signum, _frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, terminate)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["deploy", "cleanup", "request", "request-cleanup", "request-network-audit", "audit-network", "request-network-migration", "migrate-network", "runner", "restart-runner", "status", "plan"])
    parser.add_argument("--min-free-gb", type=int, default=40)
    parser.add_argument("--reserve-gb", type=int, default=5)
    parser.add_argument("--skip-backup-agent", action="store_true",
                        help="Direct deploy only: leave the host Backup Agent untouched")
    args = parser.parse_args()
    if args.skip_backup_agent and args.command != "deploy":
        parser.error("--skip-backup-agent is only valid with deploy")
    if not 1 <= args.reserve_gb <= args.min_free_gb:
        parser.error("Require 1 <= reserve-gb <= min-free-gb")
    if args.command == "plan":
        print("Cleanup: default-builder cache target 20 GiB, preserve recent reusable cache; dangling images only. No containers/volumes/tagged images/runtime deletion.")
        print(f"Deploy: source/checks -> cleanup -> {args.min_free_gb} GiB free -> tests/build -> source unchanged -> Backup Agent install/restart (direct deploy) -> up --no-build -> verify.")
        print(f"Stop build if free space drops below {args.reserve_gb} GiB. No Git pull/reset/push, no automatic rollback.")
        print(json.dumps(source(), indent=2))
    elif args.command == "status":
        for name in ("runner.json", "request.json", "processing.json", "latest.json", "rejected.json"):
            path = STATE / name
            if path.exists():
                print(f"{name}: {path.read_text()}")
        print(f"Logs: {STATE / 'runs'}")
    elif args.command in ("request", "request-cleanup", "request-network-audit", "request-network-migration"):
        request({"request":"deploy", "request-cleanup":"cleanup", "request-network-audit":"audit-network", "request-network-migration":"migrate-network"}[args.command])
    elif args.command == "runner":
        runner(args)
    elif args.command == "restart-runner":
        restart_runner(args)
    else:
        with lock("deploy.lock"):
            run_id = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ-") + uuid.uuid4().hex[:8]
            return Pipeline(run_id, source(), args.min_free_gb, args.reserve_gb).execute(
                args.command, manage_agent=args.command == "deploy" and not args.skip_backup_agent)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (Exception, KeyboardInterrupt) as error:
        print(f"CI/CD stopped: {error or 'Interrupted'}", file=sys.stderr)
        sys.exit(1)
