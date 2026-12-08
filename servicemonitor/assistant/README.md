# Deploy Monitor AI Assistant v1

## Reproducible development tests

Run `bash servicemonitor/assistant/test.sh` from the repository. It uses ignored
`.dev/assistant-venv`, installs the same exact direct requirements as the image
(preferring `uv`, otherwise Python venv/pip), and validates the real workflow
imports including LangSmith and SQLite checkpointing before running tests.
It reuses an intact environment and repairs missing packages; do not run these
tests with bare system Python or an unrelated temporary venv. Python 3.12+ and
package-index access are needed for the first setup. The host CI runner runs this
entry point before building images, so it also prepares the local environment for
later agent use. Missing imports fail setup instead of silently skipping tests.
The separate Docker Gradio stage still owns the 8 isolated runtime tests.

## Mandatory on-premises dependency check

The assistant inspects dependency manifests, application sources, environment
examples and Compose at a pinned Git commit. Hosted database/storage/auth/cache/
queues/realtime/search/vector and required inference dependencies prevent a
deployment proposal. SDK references are review signals, not proof of cloud use;
README-only references and lockfiles are not sufficient evidence of a runtime
dependency. Configured public/unknown infrastructure endpoints also block.

Large repositories are checked in bounded batches with
`check_local_dependencies`. Progress is retained in the inspection; unscanned,
unreadable or truncated source cannot pass. A pass means no known cloud dependency
was found in the scanned scope, not network isolation or runtime acceptance.
Core workflow code still needs an offline runtime test. Build-time package downloads,
ingress tunnels and this platform's configured model provider are separate concerns.

Blocked results provide a generalized development-AI prompt, including source
locations, local replacements, auth/RLS/storage compatibility, data-preserving
migration, backup/restore and offline acceptance tests. Never automatically migrate
production data, reset credentials or substitute PostgreSQL for every data model.
After code changes, Pull & retry checks the new commit. Chat approval cannot clear
the gate. Create/prepare/start/deploy are checked in the backend; confirmed create
and start/deploy actions check again before mutation. Existing manual controls and
running services are not changed by this assistant policy.

## Script Web Apps (manual and AI)

Deployments → New Deployment → **Script Web App** provides Source → Tool setup →
Review. Saving does not deploy. Use the existing Deploy action, then open Ports &
Links and test with sample data. There is no Publish step or public tunnel.

Manual setup uses authenticated `scripts/*` deterministic endpoints in the private
preparation service. It does not call a model, consume AI budget, or require AI to
be enabled. The preparation sidecar must still be running. The UI and AI share
`script_apps.py` validation/generation. Original application files are not edited.
Generated files are stored under `.deploy-monitor/script/` in `managed_files` and
overlaid on the isolated checkout. Settings can be exported/imported from the UI.

Start with a working single Python/Bash command, or choose a simple Python function.
Each argument stays fixed unless the user explicitly maps it to an input or output.
Python scanning uses AST only; it never imports the source or executes `--help`.
Interactive terminal input, known desktop automation and unsupported signatures
produce author guidance. Static analysis is bounded and is not a proof of behavior.

The first version supports text, numbers, choices, booleans (function parameters),
single-file inputs, JSON-compatible function results and file downloads. Command
checkbox flag insertion, dynamic Python signatures, interactive scripts, Windows
desktop applications and multi-step shell commands require author changes. Python
dependencies use a requirements text file; projects using other package managers
need an author-provided requirements file for this version. System tools use explicit
Debian package names. No packages are installed on the deployment host.

Each image contains separate web/tool Python environments and the reviewed setup.
Every job runs in a child process with its own working directory. Tool code should
read packaged assets relative to `__file__`/its script path and write results in the
current job directory or `TOOL_OUTPUT_DIR`. Default limits are one concurrent job,
20 queued jobs, 300 seconds, 1 CPU, 1 GiB memory, 512 MiB shared temporary job storage,
50 MiB per upload/download and 24-hour retention. Container replacement clears
temporary results. Downloads require the originating browser session and expire.
The Gradio service uses the platform's neutral light/dark palette and system fonts.

The loopback/10.255.0.0/16 restriction applies only to the Deploy Monitor management
platform. Generated services listen on 0.0.0.0:7860 inside their containers and use
standard published ports. They accept Docker bridge/NAT, LAN and reverse-proxy
connections, including Cloudflared routes. Operators manage service access controls
and publication separately; the generated app has no platform account integration.
Client forwarding headers do not grant session or download access.

Runtime version 2 removes the incorrectly inherited platform IP allowlist. For an
existing version 1 tool, use Edit tool setup → Scan source → Prepare & review →
Save settings → Deploy. Re-deploying unchanged version 1 files does not upgrade them.
Restoring a version 1 image from History also restores its old network behavior.

History retains immutable images and Compose snapshots including the script setup
label. Restoring an image restores the setup baked into that image, not the current
editable settings shown in Config or any runtime data. Updating tool settings never
automatically redeploys. Conversion from an Application explicitly reviews replacement
of the primary Compose entry; use a separate Deployment to preserve an existing app.

The assistant image build has an isolated Gradio test stage. It tests Python CLI,
Bash CLI and function workers, upload/download session boundaries, timeout and requests from loopback, LAN, Docker NAT, public IPv4/IPv6 and proxies. These tests do not establish behavior of arbitrary user scripts.

The right-side assistant prepares GitHub deployments, inspects runtime/build logs,
and proposes start, stop, and redeploy operations. It uses the existing Stack API,
permissions, providers and name-input confirmation UI. Application code, dependency
manifests, database schemas and feature changes are handed to the user's development
AI as a concrete prompt. The deterministic deployment prompt remains available in
the assistant and Deployment Info even when AI is disabled or unavailable.

## Setup

Admin: Settings → AI Assistant. Select OpenAI, Anthropic / Claude, or Google / Gemini,
enter a model ID and API key, then run **Test connection & tools**. This performs a
real function-call/result round-trip and records usage. Enable and save only after
it succeeds. Native Responses, Messages, and generateContent adapters preserve each
provider's tool identifiers and Gemini thought signatures. Endpoints are fixed to
the official APIs; custom proxies/Vertex/Azure are not supported in v1.

Settings includes default/monthly user budgets, per-task bounds, output limits,
repair attempts, and optional USD pricing per million tokens. Total and By user
views report this month or all time. Requests count every model invocation; tasks
group tool rounds. Costs are estimates from admin-entered rates captured with each
request. Missing prices stay unpriced, rather than implying zero cost.

**Context budget per call** is a separate configurable bound (32,000–1,000,000;
default 200,000). It includes input, tool schemas, protocol overhead and output
allowance using a conservative UTF-8 byte-based estimate, not exact tokenizer
counts. Keep it within the selected model's actual context capacity. Increasing
**Tokens per task** only changes the cumulative task allowance. Monthly, task and
context boundaries are read from saved settings before each model call, including
calls in active tasks and existing conversations paused at a context limit.
Already submitted requests are not cancelled. Changing limits never resets usage
or outstanding reservations. **Default monthly tokens** applies to users without
a custom allowance. **By user** shows which value applies and offers **Use default
monthly tokens** to remove an override; existing overrides are preserved on upgrade.
Such pauses retain checkpoints and drafts. Model-facing repository evidence is
bounded with counts and explicit omissions; full paths and symlink evidence remain
stored for validation and reviews. Omitted symlinks are never assumed safe.

Before an AI repository inspection, **Confirm repository branch** shows GitHub's
default branch and up to 100 listed branches. An exact unlisted branch may be
entered and is verified on confirmation. Chat text can suggest a branch but cannot
confirm it. A tag must first have a branch created from it in the fork. Confirmation
pins the inspected commit; an existing deployment's explicit commit pin is retained
when keeping its configured branch. Source/account changes invalidate the card.
Request another source or use Pull & retry to refresh a changed repository. Branch
confirmation does not authorize repository writes, settings changes or deployment.

New-install per-task defaults are 200,000 tokens and 24 model calls. Existing saved
admin settings are preserved on upgrade. One message plus its tool rounds is a task;
auto-debug is a separate task, and a full deployment can span several tasks. The
monthly limit still applies across all tasks. Recent task usage lists the latest
30 task/model groups with kind, status, calls, tokens and outstanding reservations;
connection tests are identified separately. A completed assistant turn is not proof
of a successful deployment. Use these measurements to tune limits; the task cap
must also accommodate the next call's conservative reservation.

Users see allowance and usage from the gauge button. A remaining-budget threshold
of 25% is the default, 0 disables the notification. Warnings are in-app notifications
while signed in, once per user/month/threshold per browser until the balance rises
again. No email or OS push is sent. Budgets reset at calendar month boundaries in
Asia/Taipei. SQLite transactions reserve tokens before calls, including concurrent
requests. Reservations use conservative serialized UTF-8 size plus output allowance;
a call may be blocked before the displayed balance reaches zero. Provider failures
or missing usage retain reservations, including after restart. They remain visible
as unknown usage; v1 has no automatic refund/reconciliation against provider bills.

## Deployment workflow

1. Select a Deployment, or ask to deploy a new GitHub repository. Admins can open
   the existing Git Account form directly; its domain defaults to github.com.
   Provider tokens never enter chat. Non-admins use an existing Deployment's account
   or public repositories; creating shared private Git accounts remains admin-only.
2. Inspection pins a commit and reads bounded repository files. Generated edits are
   restricted to Dockerfile variants, Compose, .dockerignore, and .env.example.
3. Review current and proposed contents. Choose platform-managed files, an atomic
   GitHub commit using the configured account, or manual copy. GitHub requires actual
   Contents write permission and branch-policy acceptance; app permissions do not
   imply token write access. Branch drift rejects the commit; pushes never force.
4. Confirm the exact Deployment name using the platform's existing input dialog.
   Reviews expire after 15 minutes, are owner-bound, and cannot execute twice. The
   server reauthenticates, checks configuration drift, and serializes its own actions
   per Deployment. Manual platform/API writers are not transactionally locked with
   assistant actions; avoid concurrent manual edits while applying a review.
5. Saving files does not deploy. Redeploy separately asks current pinned source or
   latest branch revision, then confirms the resolved commit. Existing Compose
   overlays, unrelated file dependencies and managed files are preserved.
6. Follow the actual platform job to completion and inspect service state. Docker
   Compose config/build runs through the normal deployment pipeline. Draft validation
   checks YAML, paths and deployment policy; it is not proof that the image builds.
   Application HTTP behavior is not automatically verified in v1.

For a new Deployment, a single reviewed creation action initially stores generated
files in platform settings. After creation the user can request a file draft to
commit them to GitHub or copy them, using the same review workflow.

On failure, bounded auto-debug reads authorized logs and source and prepares a
repair draft or developer-AI handoff. It does not automatically restart containers,
retry a Git write, or mutate application logic. Every repair application/redeploy
requires a fresh confirmation. Stop AI prevents further model rounds; an already
submitted Docker job continues. Restarted/interrupted actions remain unknown and
are never automatically replayed. If GitHub succeeds but Stack settings fail, the
commit is retained in the action result for manual recovery.

## Runtime and persistence

Core proxies authenticated `/ai/*` requests to an internal Python service. The
sidecar has no published port or Docker socket. Every request is authenticated
again through Core; mutations use the requesting user's permissions. The internal
Git credential bridge additionally requires a server-only secret. SQLite stores
personal sessions, drafts, approvals and usage in the `assistant-data` named volume.
API keys use Fernet encryption. Back up that volume and the host's private
`servicemonitor/.env` containing ASSISTANT_SECRET_KEY; losing that key prevents
recovery of saved model credentials. Do not commit either. Core/Periphery retain
managed files in their normal Stack configuration/database backups.

Source/log snippets are sent to the selected model provider. Known credential
patterns and configured environment values are redacted, but redaction is not a
complete detector for every application-specific secret. Review repositories and
avoid logging secrets. No provider keys or user bearer tokens are stored in sessions.

Platform-managed files overlay an isolated copy of a clean Git checkout. Staging
preserves relative symlinks whose resolved targets stay inside the repository,
rejects broken/cyclic/external/.git links, limits source size/file count and never
alters the cached checkout. It never recursively follows links during copying.
Managed overlays cannot traverse or replace symlinks; review source repairs first.
Named volumes preserve application data. Staged source directories under
`.assistant-sources/<stack-id>/` are retained in v1; monitor disk usage and review
old stages manually rather than deleting paths that a workload may still reference.
The existing Deployment Info editor can save platform files without AI access.
Its name-confirmed Use repository files control removes overlays after you commit
the files and select the intended source in Config; it never deploys automatically.
Repository-managed files avoid this staging requirement. Administrators can prepare
host bind mounts under explicit `/data/<directory>` paths. Action cards list service,
host path, container path and read/write mode and require an unchecked-by-default
consent checkbox plus normal name confirmation. The backend verifies exact mappings,
then rechecks administrator status before writing. Other host paths, Docker sockets,
privileged access and custom volume-driver host options remain rejected. This is
reviewed host access, not proof of host path ownership or symlink safety; no host
permissions/directories are automatically changed by the review operation.

### Source recovery and review continuity

Inspection reports actual symlink blob targets and resolves them against the Git
tree at the pinned commit. Safe links are not blockers. Up to 32 link targets are
read automatically; unresolved/truncated evidence stays uninspected, never safe.
Deployment candidates include Dockerfiles and Compose variants with test/development
hints; actual service contents must still be inspected before choosing a file.

`propose_source_repair` is a narrow exception to deployment-only editing. It prepares
up to 12 exact inspected symlink changes: remove the link, or materialize its existing
internal regular text target. The model cannot supply new application code. The UI
shows path, original target, reason, proposed contents or deletion impact. Separate
source consent and name confirmation are required. Git credentials stay server-side;
actual repository/group write permission and branch policy still apply. Execution
rechecks branch HEAD, target content and symlink identity, commits only reviewed paths
and never force-pushes. It does not change deployment pins or restart services.
Read-only accounts can use the retained review for manual repository edits instead.

Expired pending actions can be refreshed without a model call. Refresh rechecks
deployment/source drift where relevant, supersedes the old action, and discards all
prior consent. Completed/failed/unknown operations cannot be replayed through refresh.
Running deployment actions expose the last successful status check and available
stage names, with an explicit message when Docker has not returned logs yet. This
does not claim to stream build output. Authentication errors explain that saved
conversations/reviews survive re-login; already submitted Docker jobs may continue.
Known bootstrap admin-password log messages are redacted before entering model context.

## Validation

`python3 -m unittest discover -s servicemonitor/assistant/tests -v` tests provider
wire formats, usage/permission boundaries, single-use approvals, config/branch drift,
settings preservation and partial GitHub success recovery. These use mocks and do
not prove live model access. Docker builds run these tests plus the existing Rust,
client and UI checks. Runtime verification checks assistant health/authentication and
source labels. A real provider round-trip still requires an admin's configured key.

## First deployment and failure recovery

Start requests now inspect actual service/container presence. Missing containers
produce a **First deploy** review pinned to the configured commit, rather than a
Start request that cannot work. Existing stopped containers still use Start. A
stale Start review never silently turns into Deploy at execution time.

Port checks read current Compose mappings, Stack environment/overrides and the
user-authorized server container inventory. Known conflicts block an operation
review and show suggested host ports. The user chooses a port, reviews the change,
and confirms the Deployment name; only `port_overrides` is saved. Container ports,
other overrides and repository files are preserved. Deployment is a separate
confirmation. Availability is a snapshot, not a socket reservation: host processes,
other users' inaccessible resources and later changes can still cause conflicts.
Complex/multiple Compose files or unresolved variables require manual review in
Ports & Links rather than an ambiguous automatic rewrite.

Known no-container, image-preparation and port failures use deterministic
explanations/suggestions without extra model calls. Other errors keep the bounded
AI investigation. Read tools return compact configuration and failed log stages;
the model loop stops as soon as a draft or review is ready. Per-task and monthly
budget limits have distinct messages, and recent action states are included in
follow-up context so a completed action is not treated as still pending.

Pre Build release preparation now downloads a missing **image-only** service image
before capturing immutable IDs, even when Auto Pull is off. Already-present images
are not refreshed by this fallback; services with build definitions are not pulled.
Failed image preparation/capture preserves earlier job logs and includes bounded,
sanitized Docker stderr rather than hiding the failure behind an `image` label.


## Multiple tools in one Script Web App

Generator/schema version 3 stores `tools[]` and a `default_tool`. Each tool has a
stable ID, display name, description, enabled flag, fixed Python function or
Python/Bash command entry, inputs, outputs and timeout. Website title, source
revision, requirements, system packages, port, retention and total concurrency
are shared. Limit: 12 configured tools and at least one enabled tool. Legacy
single-tool configurations normalize to an enabled `main` entry when edited;
existing containers and historical images are not rewritten or redeployed.

Manual setup: scan source, Add tool, paste a known working command (or explicitly
choose a task-level function), map inputs/downloads, save the tool draft, choose
enabled tools/default, and Prepare & review. Save/Create and Deploy remain
separate. Scanning reads AST/text only; supported signatures do not identify main
functions or prove runtime compatibility. “I’m not sure” offers author guidance
and cannot silently save an arbitrary entry. A source scan does not discard
unsaved tools. Test every enabled tool with sample data after deployment.

AI setup must call `select_script_tools` before preparing script files. The
selection card starts with no choices, requires a default from the selected set,
and records confirmation through an authenticated, owner-scoped UI endpoint.
Models cannot confirm this review. The server checks the inspection/commit and
exact selected IDs/entry identities/default before generating a draft or creation
proposal, including direct managed-file paths. Explicit reselection or changed entries supersede old choices. Reinspection of the same repository/branch/commit reuses its inspection ID, and repeated requests for the same entries retain confirmation.
The model receives the current selection in follow-up context. The separate
Create/Save/Deploy confirmations are still required; feature selection does not
submit a platform job. If AI budget runs out, the selection is retained and manual
setup is still available.

Only enabled tools get fixed runtime callbacks; browsers cannot choose filenames,
functions or arbitrary command lines. The web selector preserves each tool's own
fields/results, and all callbacks share the same queue concurrency group plus a
runtime semaphore. Jobs use fresh processes/directories and session-owned download
tokens. Tools still share a container and dependency environment; incompatible
packages, privileges or trust boundaries require separate Deployments. The
management LAN allowlist never applies to these published services.


When bounded automatic repair stops, the card waits for repository changes.
**Copy code-fix prompt** hands repository-only work to the user's development AI:
explicit task-level entries, non-interactive Linux execution, input/output and
dependency contracts, README examples and acceptance tests. It excludes platform
operations, settings and permissions. Observed errors and optional platform setting
checks remain separate in the card so a configuration error does not require
rewriting working code. Copy retains the existing HTTP-compatible fallback.

After reviewing, committing and pushing the fixes, **Pull & retry** reads the
inspected GitHub branch's latest commit. An unchanged commit produces a push/branch
hint without starting a model task. A new commit creates a fresh pinned inspection
and bounded AI check; old inspections cannot be used to prepare that retry. Failed
fetches or unavailable AI budget release the conversation for retry. This action
never mutates the deployed checkout, changes its pin or starts a deployment.
Previous feature choices remain context; changed sources require renewed validation
and normal feature/file/action reviews. Minimal error/source context is retained,
not raw failed arguments or credentials. Older repair cards are upgraded on read.


## Embedded LangGraph workflow (local only)

The assistant uses a `StateGraph` in `workflow.py`: context -> model -> tools,
with a separate `wait_for_user` interrupt node. Model/tool results are checkpointed;
features, file/action reviews, ports, repository handoffs, budget and step limits
pause explicitly. A subsequent authenticated chat resumes the interrupt and refreshes
current source, selection, drafts, action results and repair evidence. Chat text
never substitutes for an approved feature card or action confirmation. A repository
handoff also defers any other tool calls in the same response.

`workflow.sqlite` lives alongside `assistant.sqlite` in the existing local
`assistant-data` volume. The standard SQLite checkpointer encrypts serialized data
using the existing assistant key. Thread IDs are derived from owner + conversation;
all accesses still pass normal ownership checks. Credentials, Core clients and
provider configuration are invocation closures, never graph state/configuration.
Keep this volume and its existing secret when upgrading or restoring. The latest
32 checkpoint snapshots are retained per conversation; replay/time travel is not
exposed as a product operation. SQLite remains appropriate for this single-process,
small-team service; scale-out requires a separate storage/concurrency design.

Complete provider tool exchanges are retained across chat turns and capped at
60 KB by removing whole oldest exchanges. The original request and fresh structured
facts are supplied separately. Provider/model changes rebuild their protocol from
saved text. Old conversations migrate on their next message; existing reviews,
actions, settings and runtime data are not rewritten. This is explicit context
selection, not automatic semantic summarization or cross-conversation memory.

After a process crash, a new user message refreshes context from the checkpoint
without blindly replaying an uncertain provider call or tool proposal. Tool-call
receipts retain completed results; uncertain receipts require inspection. Actual
Git/platform mutations remain in the existing confirmed executor with atomic
claims, permission/configuration checks and platform job tracking. No checkpoint
resume or graph retry automatically redeploys a service.

No LangSmith service, hosted Agent Server, remote graph, remote checkpoint store,
or remote telemetry is used. Tracing is disabled in the runtime environment and
in an explicit `tracing_context(enabled=False)` around every graph operation.
The transitive LangSmith Python package is present as a LangChain dependency but
its cloud service is not enabled. Existing user-configured model APIs, GitHub and
Core calls are unchanged. No new host service, port or account is required.

Run the assistant tests with the pinned `requirements.txt` installed in an isolated
environment, or use the canonical Docker pipeline. Workflow tests use the real
LangGraph/SQLite runtime with fake model/platform calls and blocked network access
for the local-only check. Do not run a separate build alongside that pipeline.
