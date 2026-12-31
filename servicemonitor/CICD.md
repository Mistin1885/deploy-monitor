# Deploy Monitor local CI/CD

The maintained entry point is `bash servicemonitor/cicd.sh`. It always uses this
fork, existing Compose project and credentials. There is no GitHub webhook,
network listener, automatic Git pull/reset/push, or scheduled deployment.

The runner is optional. Build optimizations live in Dockerfile, Compose and Cargo
dependencies. See [BUILDING.md](BUILDING.md) for ordinary Docker commands that can
be used by other CI tools, including cache capacity and persistence requirements.

## Local files

- `cicd.py`, `cicd.sh`, and this document are versioned deployment logic.
- `cicd.example.sh` is a local example; `cicd.local.sh` is this machine's real
  entry point. Both are intentionally in `.gitignore` and `.dockerignore`, as
  requested. They contain no credentials. A fresh clone can recreate either using
  the template below; the actual deployment logic remains in version control.
- `.cicd/` contains private requests, locks, status and logs, excluded from Git and
  Docker contexts. Do not publish these files: build output can contain details
  from dependencies or application commands. Existing `.env` stays private.

```bash
#!/usr/bin/env bash
set -euo pipefail
DEPLOY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$DEPLOY_DIR/cicd.sh" "${1:-deploy}" --min-free-gb 40 --reserve-gb 5
```

## Commands (from the repository root)

```bash
bash servicemonitor/cicd.local.sh plan             # read-only source/policy
bash servicemonitor/cicd.local.sh cleanup          # safe Docker cleanup only
bash servicemonitor/cicd.local.sh deploy           # complete pipeline, requires Docker
bash servicemonitor/cicd.local.sh status           # latest result and requests
```

`bootstrap.sh [--source]` and `manage.sh up|up-source|start` also enter this pipeline.
`bootstrap.sh --prepare-only` and management stop/status/down/config remain separate.
Do not start a second old/manual Compose build while the pipeline is running.

## Backup Agent on direct deploy

Run `bash servicemonitor/cicd.sh deploy` as the Docker user. The shell entry point checks
host dependencies before cleanup and prints copyable Debian/Ubuntu install commands
for missing or incompatible packages. It never invokes apt automatically. Run
`bash backup/install-ui.sh --check-deploy` to check dependencies alone.

After build and source validation, the direct pipeline runs the fixed
`backup/install-ui.sh` installer via sudo on the controlling terminal. Only run from
a trusted checkout. Without a terminal, sudo runs non-interactively and fails if
authentication is required. A busy Backup Agent or a failed installation, restart
or socket check stops the deployment before Compose up. The installer preserves
custom rules. See [installation and updates](../backup/INSTALL.md).

Use `deploy --skip-backup-agent` for a host managed separately. Queued requests
always skip the privileged step. They cannot opt into sudo via a request field.
After an agent change, use direct deploy or update the agent separately on the host.
Check `backup_agent` in the run status for `ready` or `skipped`.

## Allow the agent to request deployments

An agent without Docker socket access cannot grant itself that access. The user
can explicitly start a runner under their existing Docker-enabled host account:

```bash
cd /home/pega-user/Documents/ChatGPT/ServiceMonitor/deploy-monitor
bash servicemonitor/cicd.local.sh runner
```

Keep that terminal open. Alternatively start it in the background:

```bash
cd /home/pega-user/Documents/ChatGPT/ServiceMonitor/deploy-monitor
nohup bash servicemonitor/cicd.local.sh runner > servicemonitor/cicd-runner.log 2>&1 < /dev/null &
```

The runner is not installed as a system service and does not start after a reboot.
The terminal prints `Host runner ready` when ready. Only one runner can start.
It accepts `deploy`, `cleanup`, read-only `audit-network`, and explicitly requested
`migrate-network` operations for this checkout, with an exact
Git revision and source-content fingerprint. It never executes command strings
provided by request files. It requires a local Unix-socket Docker endpoint.

After it is enabled, the agent uses:

```bash
bash servicemonitor/cicd.sh request
bash servicemonitor/cicd.sh status
# For an explicitly requested cleanup without deployment:
bash servicemonitor/cicd.sh request-cleanup
```

The runner waits for short queue-lock contention while requests are being prepared;
it must not exit simply because an enqueue holds that lock.

The request is asynchronous. `queued` is not success. Read
`.cicd/runs/<request-id>/status.json` and `run.log`; `result: passed` means pipeline
verification completed. `runner.json` shows the last heartbeat/state; a stale
heartbeat alone is not proof that a runner is alive (builds can run for minutes).
Never report deployment complete based only on a submitted request.

The runner builds editable source and Dockerfiles from this trusted workspace
with the user's Docker privileges. Do not expose the workspace or runner to
untrusted writers. No socket permissions, groups, sudo rules or firewall settings
are changed by these scripts.

## Pipeline and cleanup policy

1. Validate the fork, Docker access and local endpoint. Lock against overlapping
   pipeline runs. Record revision, dirty state and a SHA-256 source fingerprint.
   For deployments, prepare the Assistant test virtual environment before cache
   cleanup. On Debian or Ubuntu without `uv`, install `python3-venv` for the system
   Python or the matching versioned package for a custom `ASSISTANT_PYTHON`.
2. Run bounded `docker buildx prune --builder default --force` with a 20 GiB
   cache target and `--min-free-space` matching the configured free-space guard,
   then `docker image prune --force`. Recent reusable cache is retained when
   capacity allows. The default builder may contain other projects; their older
   caches can be evicted too. Custom builders are not swept. Active/unreclaimable
   cache may prevent reaching a target; limits are not a disk quota.
3. Require 40 GiB available on the checkout and Docker data filesystem before
   building. Check shell/Python syntax, Git whitespace and pipeline tests. Prepare
   existing credentials, select an available internal port, validate Compose.
   Run `assistant/test.sh` to validate or install dependencies in
   `.dev/assistant-venv` and execute the real LangGraph workflow tests.
   Dependency setup failure stops before build/start.
4. Build all platform images. The Dockerfile runs Git write/commit tests,
   release-history/port tests, TypeScript client/UI builds and port-parser tests.
   During build/start, check free space every two seconds. Cancel the command if
   free space falls below 5 GiB. This is a best-effort guard against rapid disk
   growth, not a filesystem quota; cancelled builds may leave reclaimable cache.
5. Check that source files did not change during the build. On direct deploy, update and verify the Backup Agent and recheck source and disk space. Start with
   `compose up -d --no-build`. No `down` or deletion of old services happens first.
6. Run UI/API, source-label, webhook and ingress verification, then compare the
   running Core/Periphery revision labels to the requested revision.
   The deployment-directory check uses configured bootstrap credentials when
   available, tests a short-lived admin key from a Docker bridge, and revokes it.
   It checks that this read-only exception does not expose the UI or other APIs.
   Rotated credentials or 2FA produce an explicit authenticated-probe skip.

No container pruning, `image prune -a`, `system prune`, volume deletion, application
data deletion, release-history deletion or dependency-directory deletion occurs.
Tagged History images are retained even when no current container uses them.
The 66 MB of unused volumes observed during the disk incident is intentionally
not treated as disposable cache. Explicitly review any such data before removal.

Bounded cleanup avoids throwing away all reusable build work each deployment.
Rust registry/target and Yarn use cache mounts; package installs precede source
COPY. A first build with new cache mounts is still cold; subsequent UI-only
changes should reuse the unchanged Rust stage. Measure rather than promise a time. Runtime containers keep running throughout cleanup and build. A failed
build never reaches `up`; a failure during `up`/verification can leave some new
containers active. There is no automatic rollback or claim of transactional deploy.
Inspect the run log and `manage.sh status`; do not repeatedly restart a bad build.

The limits can be changed explicitly on the canonical command, for example:
`bash servicemonitor/cicd.sh deploy --min-free-gb 50 --reserve-gb 8`.

## Interrupted or stale requests

Requests expire after an hour; changed source is rejected. Finish edits before
requesting. A source change during build also blocks startup. Rejected requests
are recorded in `.cicd/rejected.json`; submit again after reviewing the reason.
If a process is killed abruptly, `.cicd/processing.json` may remain. Review its
run log and actual service state, then remove only that request file to restart
the runner. Do not erase locks to bypass a running deployment; OS locks release
when their process exits. Stop a foreground runner with Ctrl+C. For a background
runner, verify its PID in `.cicd/runner.json` with `ps` before sending SIGTERM.

Run the daemon-free regression tests using:
`python3 -m unittest discover -s servicemonitor/tests -p 'test_*.py'`.
These tests validate safety/order/failure handling; they do not prove a Docker
build or running-browser verification has succeeded.

## Upgrade an already running host runner

After upgrading from policy 1, run on the Docker-enabled host:

```bash
bash servicemonitor/cicd.local.sh restart-runner
```

This checks Docker, refuses active/pending jobs, verifies the recorded PID belongs
exactly to this checkout's runner, requests graceful exit and starts a background
runner with private logs at `.cicd/runner.log`. It does not restart application
containers. Policy 2 is recorded in `runner.json`; new requests refuse an old
runner to avoid accidentally clearing all cache. Later runner-code edits are
reloaded automatically between jobs, never during a live build.

AWS EC2 cloud execution is removed from this LAN fork. Legacy records remain
readable but cannot launch instances or be created/updated as AWS builders.

## Network policy migration

See [PORTAL.md](PORTAL.md). `request-network-audit` inventories only.
`request-network-migration` uses the reviewed source-versioned plan; it does not
build, prune, import workloads or execute arbitrary request commands. Run it only
after the policy release has passed normal deployment verification. Both operations
retain source fingerprints and the shared deployment lock. Migration journals and
private backups stay in the individual run directory.
