# Deploy Monitor AI Assistant v1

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
rejects symlinks, limits source size/file count and never alters the cached checkout.
Named volumes preserve application data. Staged source directories under
`.assistant-sources/<stack-id>/` are retained in v1; monitor disk usage and review
old stages manually rather than deleting paths that a workload may still reference.
The existing Deployment Info editor can save platform files without AI access.
Its name-confirmed Use repository files control removes overlays after you commit
the files and select the intended source in Config; it never deploys automatically.
Repository-managed files avoid this staging requirement. Managed drafts reject host
bind mounts, privileged access and custom volume-driver host options; configure
advanced deployments manually after reviewing their effects.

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
