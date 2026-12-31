# Deploy Monitor

An internal service management platform built on the Komodo fork in this repository.
The main workflow is **Deployments**: select a server, connect a Git repository or
image, configure Compose, build, deploy and keep the latest five image versions.

For **Resources → Backup**, see [host agent installation](backup/INSTALL.md) and the [backup and recovery guide](backup/README.md).

## Run

From the root of this checkout on a Linux host with Git, Python 3.12 or newer,
Docker Engine, Docker Compose and Buildx. Direct deployments also install and restart the systemd Backup Agent after the build. On Debian or Ubuntu, install Restic 0.16.4+, curl with AWS SigV4 and venv
support for the system Python if `uv` is unavailable:

```bash
sudo apt-get update
sudo apt-get install -y python3-venv restic curl
```

Run the deployment commands from the repository root:

```bash
bash deploy/deploy.sh start
bash deploy/deploy.sh status
bash deploy/deploy.sh stop
```

Run the script as a user who can access the local Docker daemon. On a fresh host,
`start` creates the directories below and generates `servicemonitor/.env`. It can
prompt for `sudo` to create the directories under `/data`. It then runs the fork's
build, startup and verification pipeline. Allow at least 40 GiB of free space on the
checkout and Docker storage filesystems after bounded cache cleanup. `status`
lists the platform containers, including stopped ones. `stop` stops the platform
containers and preserves their data. Workloads already deployed on Docker have
their own lifecycle and restart policies.

| Setting | Fresh installation default |
| --- | --- |
| `SERVICE_MONITOR_DATA_DIR` | `/data/internal_service/deploy_monitor` |
| `PERIPHERY_ROOT_DIRECTORY` | `/data/internal_service/deploy_monitor/periphery` |
| Application data directory | `/data/internal_service/deploy_service/<deployment-name>` |
| UI port (`KOMODO_PORT`) | `9120` |
| Private Core port (`BU18_CORE_PORT`) | `19120` |

Existing `servicemonitor/.env` settings and credentials are preserved. The
initial administrator credentials are in `KOMODO_INIT_ADMIN_USERNAME` and
`KOMODO_INIT_ADMIN_PASSWORD` in that file. To assign a workload its own persistent
directory, create the directory on the target Docker host, set `APP_DATA_DIR` in
the deployment's **Config → Environment**, and use `${APP_DATA_DIR}` on the host
side of the workload's Compose bind mount. Set `restart: unless-stopped` for each
workload container that should come back when Docker starts at boot.

Open `http://127.0.0.1:9120` on the server or `http://<server-10.255-address>:9120`
from the management LAN. Set `KOMODO_HOST` in `servicemonitor/.env` to the URL you
use to reach the UI. The Linux host-network gateway allows actual peers from
`127.0.0.1`, `::1` and `10.255.0.0/16`. Incoming webhook routes are disabled.
Keep the management UI on the trusted LAN.

The UI build fetches locked Yarn packages from `registry.npmjs.org` and retries
once with a fresh cache if the first install fails. If `EAI_AGAIN` persists,
check DNS and HTTPS access to that registry from the Docker builder. Then rerun
`bash deploy/deploy.sh start`.

- [Deployment and maintenance](servicemonitor/README.md)
- [Traditional Chinese user guide](servicemonitor/docs/user-guide-zh-TW.html)
- Local API reference: `/docs`

## Development

Read [AGENTS.md](AGENTS.md) before making changes. Backend code is Rust, the UI is
React/TypeScript with Mantine. Build definitions and application sources must come
from this checkout. Runtime data and credentials must never be committed.

The visible product name is Deploy Monitor. Existing internal API resource identifiers,
crate/package names and environment variables retain their upstream names for
compatibility. The original single-container Deployment, Build and Repo records
are retained; an explicit conversion aid is available in the new Deployments UI.

## License and attribution

This project is derived from [Komodo](https://github.com/moghtech/komodo).
Original copyright notices and the [GPL license](LICENSE) are retained. Product
branding changes do not remove the upstream attribution or licensing obligations.
