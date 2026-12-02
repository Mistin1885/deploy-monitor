# Build and deploy with any CI tool

The optimization belongs to the Dockerfile and Compose configuration. The local
runner is optional orchestration; GitHub Actions, GitLab CI, Jenkins or a shell
can run the commands below on a trusted Linux Docker host.

## What travels with the repository

- `Dockerfile`: Cargo registry/git/target cache mounts, Yarn download cache,
  dependency installation before source COPY, Rust and frontend checks, and
  final runtime artifacts. AWS EC2/SSO/STS SDKs are removed from Cargo manifests
  and the lockfile, independent of CI tooling.
- `compose.yaml`: one shared fork build context, Dockerfile and source revision;
  Core/Periphery targets share the Rust build stage. Existing runtime volumes,
  local Core binding and LAN gateway remain configured here.
- `prepare.py` / `preflight.py`: initialize or preserve host settings and choose
  an available private Core port. Neither requires the local runner.
- `verify.py`: verifies the running application, provenance labels and ingress
  restrictions without the runner.

Use modern Docker Compose and BuildKit. Do not pass `--no-cache` for routine
deployments. A first build, changed toolchain or empty builder will still be cold.

## Ordinary Docker commands

Run from the fork root on the deployment host. Preserve the existing
`servicemonitor/.env`, application data and Docker volumes.

```bash
set -euo pipefail
python3 servicemonitor/prepare.py
python3 servicemonitor/preflight.py
export SOURCE_REVISION="$(git rev-parse HEAD)"
if [ -n "$(git status --porcelain)" ]; then
  SOURCE_REVISION="${SOURCE_REVISION}-dirty"
fi

docker compose --env-file servicemonitor/.env \
  -f servicemonitor/compose.yaml config --quiet
docker compose --env-file servicemonitor/.env \
  -f servicemonitor/compose.yaml build
docker compose --env-file servicemonitor/.env \
  -f servicemonitor/compose.yaml up -d --no-build
python3 servicemonitor/verify.py
```

The project name is declared in Compose. Do not change it on an existing host:
that would select different named volumes and containers. No CI provider-specific
Dockerfile or application code is required. Never upload the host `.env` into
the build context or commit it.

## Cache capacity is a builder policy

Compose does not declare a hard quota for the daemon's build cache. Put this
standard Docker step in any CI pipeline using the default builder, or configure
equivalent BuildKit garbage collection on a persistent builder:

```bash
# 20 GiB cache target; seek 40 GiB free, retaining recent reusable entries.
docker buildx prune --builder default --force \
  --max-used-space 21474836480 --min-free-space 42949672960
# Only dangling images; never add -a or volume pruning here.
docker image prune --force
```

Run this before the build, then confirm at least 40 GiB is available on the
checkout and Docker data filesystem. Monitor free space while building and stop
before it drops below 5 GiB. These targets are not hard quotas: active cache,
other processes and application data may prevent reaching them. Cleanup of the
default builder can evict other projects' old cache too.

The local CI implementation adds these capacity guards, source fingerprints,
serialization and logs. When replacing it, carry these checks into the new CI's
job steps. Build from an immutable checkout and do not deploy if sources changed
or checks failed. Build before updating containers; keep data volumes intact.

## Persistent versus disposable CI workers

Dockerfile cache mounts live in the selected builder. A persistent self-hosted
builder retains them across jobs regardless of whether Jenkins, GitLab or another
tool starts the job. A brand-new disposable worker has no local cache: changing
CI tools alone does not transfer it.

For disposable workers, configure the provider's supported BuildKit layer-cache
import/export (for example a private registry cache). Do not assume a layer-cache
export also preserves the contents of Cargo/Yarn cache mounts; check the backend
and use a persistent builder or an explicit cache-mount persistence mechanism
where needed. Keep private source/cache artifacts within authorized storage.

Measure cold build, unchanged warm build and UI-only changes separately. An
unchanged warm build demonstrates cache reuse; it does not promise that a Rust
source change, dependency update or new architecture will complete equally fast.
