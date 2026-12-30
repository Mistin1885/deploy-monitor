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

## Deploy Monitor product scope

- Visible product branding is Deploy Monitor with a generic server icon. Preserve GPL
  attribution and stable internal API/crate/environment identifiers.
- The top-left header brand is "Deploy Monitor", with a server icon and
  the upstream Komodo header proportions (32px icon, h2/450 text), centered
  on one line. Product UI copy is English; keep the user guide in Traditional Chinese.
- Reuse Mantine/mogh_ui theme tokens and existing controls. Prefer compact source
  metadata over informational alert banners; reserve alerts for actionable warnings.
  Historical collapses through its title, not a separate full-width button.
  Keep deployment/service names, counts and table labels at normal text contrast;
  do not fade them for visual hierarchy. Deployment list rows and expanded service
  panels should not change background on hover.
  Test changed UI in light/dark mode and at narrow widths before delivery.
- The public navigation is Dashboard (including stats/history), Containers,
  Terminals, Servers, Deployments (Stack-backed), Volumes, Images, Backup, Procedures, Actions, Alerts,
  Updates, Schedules and Settings. Do not reintroduce separate Build/Repo/Sync/Swarm
  entries through selectors, search, related resources or procedure menus.
- New Deployments own their source/build/settings workflow. Keep legacy records
  and require review before conversion; do not silently stop existing containers.
- Source-file drafts must work with read-only Git tokens. Compose, Dockerfile and
  custom files share one editor/copy flow; missing files are setup guidance, not
  authentication failures. Never infer token write access from app permissions.
  Direct repository saves are opt-in and still require commit review.
- Pre Build Images defaults on for new deployments. Keep the latest five complete
  image sets, validate immutable image IDs on restore, and never confuse image
  restoration with restoring database contents or bind-mounted host files.
- Management-platform LAN ingress allows actual loopback / 10.255.0.0/16 peers only. Do not trust
  client forwarding headers or mount incoming webhook handlers. Keep local API docs.
  The authenticated service-integration exceptions must remain accessible to same-host services regardless of host/bridge placement. The legacy exception is GET/HEAD `/api/deployments/links`:
  allow container/service peers, but always require an enabled admin account's
  existing API-key or session authentication. Do not extend this exception to
  other paths or methods except the explicitly authorized GET/HEAD `/api/portal/catalog`,
  which requires the dedicated `portal:read` bearer token. Pin both upstream URIs.
  This restriction does not apply to deployed services or generated Gradio apps.
  Managed Stack deployments bind host ports to loopback for the future gateway;
  container listeners still accept normal bridge/reverse-proxy connections.
  Host ports 9000–9100 are reserved. Never weaken this policy for public routes.
- Before reporting completion, distinguish local build checks, host Docker build
  and running-browser verification. The Chinese HTML guide must use real screenshots.

## Resource UI conventions

- Give resource pages a one-sentence English description through the Page
  description prop, following Procedures. Backup and Images are platform-admin only across
  navigation, server tabs, direct routes and API operations. Never delegate it
  via group page grants. Keep Volumes governed by its existing access policy.
- Before editing a resource page, compare its nearest shipped peers. Use Volumes
  (`ui/src/pages/volumes.tsx`) for storage status and filters, Actions and
  Procedures for selection and Execute, and Images (`ui/src/pages/images.tsx`)
  for a server-scoped combination. Use `Page`, Mantine controls, Lucide icons
  from `ICONS` when available, and `ResourceLink` for related resources.
- Always render shared inventory states through `ResourceStatus` in
  `ui/src/components/resource-status.tsx`. This is the single source of truth for
  exact Mantine color tokens, default badge variant, text case and 100px minimum
  width. In Use and Available have different meanings from Unknown. History is
  a separate retention marker. Add new states centrally. Never approximate a
  peer's colors from a screenshot or a color name, or override the variant locally.
- For selectable lists use `mogh_ui` DataTable with controlled `selectOptions`,
  stable row keys and `SortableHeader`. Use the shared `ExecuteMenu` in
  `ui/src/components/execute-menu.tsx` or `resources/batch-executions.tsx`.
  Disable Execute without selection. Keep destructive actions last, red and
  separated. Match row and bulk permissions. Confirm scope, exclude hidden
  selections, report partial failures, and revalidate protection on the server.
- Show human-readable names and tags. Keep internal image IDs and SHA digests
  out of visible lists, tooltips, dialogs and success messages. Distinguish
  untagged images by size and creation time when reviewing operations.
- Verify light and dark mode and a narrow viewport. Compare computed background
  and foreground colors, dimensions and variant with the reference status in
  the same theme. Check filtering, select-all, disabled and mixed-protection
  states and dialog cancellation. Check existing consumers after shared edits.

## Local CI/CD and deployment authorization

- The user authorizes the agent to build and deploy this fork after completing
  requested changes, including safe pre-deployment cache cleanup. Do not ask for
  deployment confirmation again merely because a build/start is required.
- Read `servicemonitor/CICD.md` before deployment. The canonical implementation is
  `servicemonitor/cicd.sh` / `cicd.py`; bootstrap and manage start/up delegate to it.
- Local example `servicemonitor/cicd.example.sh`, real host entry point
  `servicemonitor/cicd.local.sh`, and `.cicd/` state/logs are intentionally ignored
  by Git and Docker. Keep reusable deployment logic versioned; never force-add
  host-local files, requests, logs or credentials.
- Prefer direct `bash servicemonitor/cicd.local.sh deploy` when Docker access is
  available. If the user has started the host runner, submit
  `bash servicemonitor/cicd.sh request`, then monitor the matching run status/log.
  Finish source edits before requesting; fingerprints reject stale/mixed sources.
- If Docker is unavailable and no host runner is active, the user must start the
  documented runner once. Do not claim that creating a script grants Docker
  permissions. Never weaken socket permissions or configure sudo as a workaround.
- Every platform deployment trims the default-builder cache toward 20 GiB and
  the configured free-space target, retaining recent reusable cache; prune dangling
  images only, then check/build, start and verify. Never routinely clear all cache. Do not
  delete volumes, application runtime data, existing containers, tagged images or
  History snapshots. Do not use image prune -a or system prune --volumes.
- Require 40 GiB free before build and retain a 5 GiB guard during build/start.
  These are configurable capacity checks, not a guarantee against concurrent
  disk usage. The pipeline serializes its own runs and preserves running services
  on build failure. Do not run another manual build concurrently.
- A queued request is not a deployment. Report the exact run ID, requested source,
  build/verification result and any remaining browser checks. Failed verification
  must remain failed; no automatic rollback, Git reset, commit or push is implied.

## Lean LAN builds

- Run assistant tests with `bash servicemonitor/assistant/test.sh`, not the system
  Python or an arbitrary `/tmp` venv. The script installs the image's pinned
  requirements into ignored `.dev/assistant-venv`, checks real LangGraph/LangSmith
  workflow imports, and reuses the environment. The host CI runner runs this
  same entry point before image builds. A missing dependency is a setup failure,
  never a skipped workflow test or a successful validation.

- Keep build optimizations in Dockerfile, Compose and dependency manifests, not
  only in the local runner. Read `servicemonitor/BUILDING.md` for portable Docker
  commands. Other CI tools must retain cache capacity checks and serialized,
  immutable-source deployment; cache mounts require a persistent builder or an
  explicit persistence strategy on disposable workers.
- AWS EC2 cloud builders and their SDK dependencies are removed. Retain legacy
  data/schema deserialization, but reject AWS creation and execution explicitly.
  Do not reintroduce EC2/SSO/STS SDKs for this LAN deployment. aws-lc-rs is TLS
  cryptography and must not be mistaken for the removed cloud SDK.
- Rust Cargo registry/target and Yarn caches use BuildKit cache mounts. Copy final
  binaries out of the target mount before the runtime stage. Keep package installs
  before source COPY so UI-only changes reuse dependency and Rust layers.
- CI runner policy 2 preserves bounded cache. Reject requests to old runners;
  the host can run `bash servicemonitor/cicd.local.sh restart-runner` once.
  Restart refuses pending jobs or unrelated PIDs. New runners reload code only
  while idle. Do not claim policy changes are active until runner.json reports 2.

## Service Hub integration

- Read `servicemonitor/PORTAL.md` for the optional, pull-only integration. No Hub outage may fail a deployment or generate user-facing errors.
- All managed Stack Deploy/History/Run operations enforce bridge networking and loopback-only published ports, regardless of legacy metadata. Isolated network_mode none without ports/notifications is allowed. Preserve legacy bindings until explicitly reviewed and redeployed. Host networking belongs to the separate gateway, not arbitrary applications.
- Selected services may join the internal notification network; never publish its receiver port or make Hub availability a startup dependency.

- The currently authorized migration covers only the five IDs in `servicemonitor/network-migration-plan.json`. Do not import, restart or modify other application projects. Preserve the undeployed review resource.
