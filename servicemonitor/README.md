# ServiceMonitor deployment from deploy-monitor

The application source is `Mistin1885/deploy-monitor`. This directory owns the
maintained deployment scripts, Dockerfile and Compose configuration. The sibling
`komodo-bootstrap/` only forwards to these files. The old `komodo/` checkout is
not a build source. Bootstrap never clones, resets, switches branches or applies
historical patches to this fork.

For direct Docker commands or another CI tool, see [BUILDING.md](BUILDING.md).
Dockerfile cache mounts and dependency ordering work independently of our runner.

From the ServiceMonitor workspace:

```bash
bash komodo-bootstrap/bootstrap.sh --prepare-only
bash komodo-bootstrap/manage.sh source
bash komodo-bootstrap/manage.sh config
bash komodo-bootstrap/bootstrap.sh
bash komodo-bootstrap/manage.sh status
```

Or, from this repository, use `bash servicemonitor/bootstrap.sh` and
`bash servicemonitor/manage.sh status`. The `up`, `up-source`, and `start` commands
all run the local CI/CD pipeline: safe cache cleanup, capacity checks, tests, build,
container startup and verification using this fork. See [CICD.md](CICD.md) for the
ignored local example/real entry points and the optional user-started host runner. `--source` is retained as an
alias for the default full-source build. Use `stop` to stop without removing data.
Use the scripts rather than running Compose against the compatibility symlinks:
relative build paths are anchored to this directory by the management script.

The build context is the repository root. Both Core (including CLI and UI) and
Periphery are compiled from it. Official 2.3.4 images provide runtime dependencies;
their application binaries are replaced by fork-built binaries. Build labels
record the source URL and revision, including a dirty marker for local changes.
`source` reports configured source, not the provenance of a running container.
Inspect running containers' Compose config-file labels and image revision labels
to verify which checkout was actually deployed.

Preparation preserves an existing `.env`. On first migration it copies the old
`komodo/servicemonitor/.env` privately if present; otherwise it generates credentials.
Credentials are never printed. The Compose project name `servicemonitor-komodo`,
volume names and existing runtime paths are retained to preserve database and keys.
The UI is available on the host LAN address and localhost at port 9120 through
the allowlisted gateway described below. MongoDB publishes no host port.
Do not run the old checkout's management commands after switching deployments.

Changing these files does not migrate an already running service. Verify version
compatibility and back up the database before replacing an existing deployment:
the fork may differ from the former pinned upstream version. Historical UI changes
are not automatically ported. A successful configuration check does not mean a
Docker image has built or a service has started.

## Stop or recreate services

Use the same management entry point for both the former deployment and the fork:

```bash
# Stop containers without removing them.
bash komodo-bootstrap/manage.sh stop

# Stop and remove project containers and network; retain volumes and images.
bash komodo-bootstrap/manage.sh down

# Rebuild and start using deploy-monitor.
bash komodo-bootstrap/bootstrap.sh --source
```

The management script explicitly targets the existing `servicemonitor-komodo`
Compose project, so `down` also removes containers created by the old `--source`
setup using that project name. It does not remove unrelated Compose projects.
Database/key volumes, runtime files and credentials are retained. Extra arguments
such as `-v` are rejected. Run `bootstrap.sh --prepare-only` first if the new
configuration has not yet been prepared.

## Deploy Monitor LAN entry point

The active deployment now includes a Linux **host-network gateway**. Its default
public port is `KOMODO_PORT=9120`, bound on host interfaces with an explicit peer-IP
allowlist: `127.0.0.1`, `::1`, `10.255.0.0/16`; other peers receive 403 for the
management UI and APIs. The sole exception is the read-only deployment directory
below, which authenticates service clients independently of their IP.
Core itself is published only at `127.0.0.1:${BU18_CORE_PORT:-19120}`. MongoDB and
Periphery still have no host ports. Ensure both ports are free before starting.

The gateway uses the actual TCP peer, never a caller-controlled forwarding header.
WebSockets and terminals are proxied. Incoming `/listener` requests return 404 at
both the gateway and Core. Do not attach a public tunnel or untrusted local proxy:
such a proxy would make its requests appear to originate from the trusted host.
The allowlist does not replace authentication or protect against trusted-LAN users.

Run `bash komodo-bootstrap/manage.sh verify` from the parent directory after a
successful deployment. It checks running images, local UI/API, disabled webhook
routes, and rejection of a Docker-network peer, including forged proxy headers.
Verify the 10.255 path from another machine separately; local checks cannot prove
remote routing or host firewall configuration.

## Service-to-service deployment directory

`GET /api/deployments/links` on port 9120 returns all groups' deployments with
nonempty live Link previews. It requires an enabled **admin** account's API key
and secret (or existing raw session JWT). It accepts service clients outside the
management IP allowlist; all other UI/API paths retain that allowlist. Only
GET/HEAD are permitted on this exception. No request body or pagination is needed.

```bash
curl --fail-with-body "$DEPLOY_MONITOR_URL/api/deployments/links" \
  -H "X-Api-Key: $DEPLOY_MONITOR_API_KEY" \
  -H "X-Api-Secret: $DEPLOY_MONITOR_API_SECRET"
```

For Linux Docker bridge networks, add this to the **calling service** (credentials
should come from its existing secret configuration):

```yaml
services:
  consumer:
    extra_hosts:
      - "host.docker.internal:host-gateway"
    environment:
      DEPLOY_MONITOR_URL: http://host.docker.internal:9120
```

Host processes and Linux host-network containers use
`http://127.0.0.1:9120`. Other networks or machines use a routable address of the
Deploy Monitor host, such as `http://10.255.1.20:9120`. Isolated networks, host
firewalls, and macvlan host isolation still require a working network route;
changing the hostname does not create one. No additional hosted service is needed.

The JSON response is an array, for example:

```json
[{"name":"team-website","version":"1.2.3","last_updated":"2026-12-07T01:00:00.000Z","link":["http://10.255.1.20:8080/"]}]
```

`version` is the deployed History version (or null). `last_updated` is the latest
successful deployment or resource update in UTC (or null). `link` keeps all unique
preview URLs. Empty results return `[]`. Configure each deployment's **Link host**
to an address reachable by the intended link users; otherwise the API uses the
request hostname, which may be a container-only hostname. Preview links use the
monitoring snapshot and are not HTTP health checks. Local API documentation is at
`/docs` with request examples and `/docs/openapi.json`; it sends no API calls.

## Deployment versions

New deployments enable Pre Build Images. Existing stored preferences are retained.
Full builds keep five image sets with sequential semantic versions and optional
custom versions. Only successfully captured sets consume a version. Partial-service
deployments do not create a full version. Image-only Compose applications retain
the selected images without requiring a Dockerfile.

Periphery stores private resolved Compose snapshots and history under
`$PERIPHERY_ROOT_DIRECTORY/release-history/<stack-id>/`. Directories use 0700,
files 0600; snapshots can contain resolved secrets and must be backed up privately.
Only metadata (version, commit, server, image tags and time) is sent to Core.
Each retained tag is checked against its original image ID before restoration.
History deploys use saved settings and images, with no Git fetch, build, pull, or
pre/post-deployment hooks. Database contents and bind-mounted files are not rolled
back. Changing the target server or project name requires migration, not a direct
history restore. Avoid external image pruning of retained releases.

The guide at `docs/user-guide-zh-TW.html` is generated with
`python3 servicemonitor/docs/build_guide.py` from the repository root. Browser
verification status is recorded explicitly; screenshots are embedded from the
`docs/screenshots/` directory only after actual UI verification.
# Internal port conflicts

Startup checks the private Core port before replacing containers. If it is already
used by another service, the script selects an available loopback port from
19121–19220 and saves `BU18_CORE_PORT` in the existing `.env`. Credentials and the
public port (normally 9120) are preserved. Do not stop unrelated containers to free
the old port. Run `bash komodo-bootstrap/manage.sh verify` after deployment.

## Optional Service Hub

See [PORTAL.md](PORTAL.md) for the complete catalog contract, `.env` configuration,
private/public route settings, loopback ingress, host-network gateway requirements,
internal notification connectivity and independent failure behavior. Portal-only
fields are documented in the local `/docs` OpenAPI reference. Deploy Monitor never
requires Service Hub to be installed or reachable.

### Display version and managed storage

Set `DEPLOY_MONITOR_VERSION=1.2.3` in `servicemonitor/.env` and recreate Core
through the deployment pipeline. An optional leading v is accepted. The badge
falls back to the compiled version when empty. Protocol versions are unchanged.

Volumes are server-local. Back up the Periphery root's `managed-storage.json`
alongside the separate workload data. The registry contains mappings and history,
not a backup of files. The standard Periphery has a same-path /data bind.
For additional disks expose the same absolute path under /mnt to Periphery
before registering the storage location. Verify the disk is mounted and
ownership matches the workload UID/GID. Existing directories are never chowned.
Use Settings → Users → Page access → Volumes for each group, grant target
server Attach for creation, and grant deployment Write for mount changes.
Save stages mappings. Deploy applies them. Detaching exposes the original
Compose request to validation on the next normal deployment. Unregister preserves data.

Set `DM_STORAGE_ROOT=/data/internal_service` in `servicemonitor/.env` to override
the storage root (shown with its default). New directories use
`<root>/volumes/<name>`. Use a dedicated directory below /data or /mnt.
Changing the root never moves existing data. Review existing mappings first.

For ordinary users, Deploy, History and Run require every persistent Compose
mount (including read-only mounts) to match a registered directory under this
root attached to the same deployment, service and target. A path alone is
insufficient. Use Deployment → Volumes → Attach volume. Omit the mount in
Compose or use a managed host variable. For a different source, migrate data
first and confirm the exact resolved source under Environment variables &
replacement. Stateless services and tmpfs require no registration. Inherited
volumes_from mounts are rejected. Review image-declared VOLUME paths separately.
Platform admins retain custom Compose sources, imports, storage locations and
Docker volumes. Built-in automation identities do not get this exception.
Existing containers continue using their current storage until redeployed.
Use compatible database backups and verify actual writes before retiring old data.
