# ServiceMonitor agent instructions

## Canonical development repository

- ServiceMonitor extends the user's Komodo fork at
  `/home/pega-user/Documents/ChatGPT/ServiceMonitor/deploy-monitor`.
- The fork's Git remote is `git@github.com:Mistin1885/deploy-monitor.git`.
- Make all future application changes in this repository. Treat this fork as the
  source of truth for ServiceMonitor development and deployment.
- The sibling `komodo/` checkout is historical reference only. Port desired
  changes explicitly into `deploy-monitor` before deployment.
- `komodo-bootstrap/` is a compatibility entry point that delegates to
  `deploy-monitor/servicemonitor/`. Maintain deployment logic only in the latter.
- Use `bash komodo-bootstrap/manage.sh source` to report the configured checkout
  and revision. This does not prove an existing container was built from it.

## Deployment provenance

- Services deployed for this project must use application code and build context
  from `deploy-monitor`. Keep maintained Dockerfiles, Compose definitions and
  deployment scripts in this repository.
- Before deploying, verify the source checkout, revision, build context,
  Dockerfile and Compose paths. Build changed application components from this
  fork; do not substitute an unmodified upstream application image or an image
  built from the old `komodo/` checkout.
- Third-party dependencies and base images may use their normal upstream images.
- When reporting a deployment, identify the source revision and any uncommitted
  changes, and distinguish prepared configuration from a verified running service.
- Preserve existing runtime data, credentials and volumes when changing deployment
  sources. Never commit secrets or runtime data to the repository.

## Instruction discovery

- Read this file before development or deployment work. `AGENT.md` points to this
  file for tools or users that use the singular filename.
- Also read any more specific instructions in the directories being changed.

## BU18-RD2 product scope

- Visible product branding is BU18-RD2 with a generic server icon. Preserve GPL
  attribution and stable internal API/crate/environment identifiers.
- The top-left header brand is "Deploy Monitor", with a compact server icon and
  the same default Button typography as sidebar navigation (no heading size or
  extra letter spacing). This header-specific preference supersedes the general
  branding rule above.
- The public navigation is Dashboard (including stats/history), Containers,
  Terminals, Servers, Deployments (Stack-backed), Procedures, Actions, Alerts,
  Updates, Schedules and Settings. Do not reintroduce separate Build/Repo/Sync/Swarm
  entries through selectors, search, related resources or procedure menus.
- New Deployments own their source/build/settings workflow. Keep legacy records
  and require review before conversion; do not silently stop existing containers.
- Pre Build Images defaults on for new deployments. Keep the latest five complete
  image sets, validate immutable image IDs on restore, and never confuse image
  restoration with restoring database contents or bind-mounted host files.
- LAN ingress allows actual loopback / 10.255.0.0/16 peers only. Do not trust
  client forwarding headers or mount incoming webhook handlers. Keep local API docs.
- Before reporting completion, distinguish local build checks, host Docker build
  and running-browser verification. The Chinese HTML guide must use real screenshots.
