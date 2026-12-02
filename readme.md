# Deploy Monitor

An internal service management platform built on the Komodo fork in this repository.
The main workflow is **Deployments**: select a server, connect a Git repository or
image, configure Compose, build, deploy and keep the latest five image versions.

## Run

From the parent ServiceMonitor workspace:

```bash
bash komodo-bootstrap/bootstrap.sh --source
bash komodo-bootstrap/manage.sh status
bash komodo-bootstrap/manage.sh verify
```

The compatibility scripts delegate to `servicemonitor/` in this repository.
The default UI address is `http://<server-10.255-address>:9120` (or
`http://127.0.0.1:9120` on the server itself). The Linux host-network gateway allows
only actual peers from `127.0.0.1`, `::1` and `10.255.0.0/16`. Incoming webhook
routes are disabled. Do not publish this service through an external tunnel.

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
