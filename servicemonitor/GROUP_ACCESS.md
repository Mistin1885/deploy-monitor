# Group access

Settings → Users → Review migration shows the existing administrators, resources,
individual grants and global sharing before activation. Type `ENABLE GROUP ACCESS`
to activate the reviewed snapshot. A stale snapshot is rejected. The migration
changes authorization records only; it does not redeploy workloads or alter data.
Before activation the existing policy remains authoritative. After activation,
legacy user flags, direct user grants, resource base grants and transparent mode
are not authorization sources. Retained legacy records are audit/migration data.

## Policy

- Each resource has one `owner_group_id` and audit-only `created_by`.
- Groups define creation rights and a role/additional rights on owned resources.
- Any number of groups can have independent grants on the same resource.
- Effective rights are the highest role plus the union of additional permissions
  from owned, per-resource and global group grants. There is no deny precedence.
- Viewer = Read; Operator = Execute; Maintainer = Write. Delete, ManageAccess,
  Logs, Inspect, Terminal, Attach and Processes are additional permissions.
- Admins is a protected default group with explicit global grants and platform
  administration. The user `admin` response field is a compatibility projection of
  live group membership. It is not a stored authorization override.
- Admins is never an Everyone group; keep at least one enabled member. Rename,
  deletion, changing the default policy and removing the last enabled member are
  rejected. New users are not automatically added to any explicit group.
- Other group grants can be removed without affecting permissions supplied by
  another group. Resources must be transferred before an owner group is deleted.
- Creation selects a permitted owner group. Existing API clients may include
  `owner_group_id` in Create/Copy request params. A single eligible group is
  selected automatically; multiple eligible groups require an explicit choice.
- Resource access changes require the resource name confirmation. Non-platform
  administrators with ManageAccess may share only rights they themselves hold.
  Ownership transfers and group policy/membership management require platform
  administration.

## Member defaults

On the first upgrade with group access active, ordinary groups receive the
four page grants, creation of Deployments, Procedures and Servers, maintenance
of their own resources, and Attach for server target selection. New groups
start with the same grants. Later administrator changes survive restarts.
Other groups’ resources, host terminal access, credentials, Images and platform
administration are not granted by these defaults. Existing grants remain additive.

Accounts without explicit membership share a reserved Default group. Its name
gets a suffix if already taken. Membership is calculated on each access check.
Joining a group drops fallback access immediately. Leaving the last group restores
it. Resources remain with their owner group. Explicit Everyone grants still apply.
Use separate groups for sensitive workloads and disable accounts to revoke access.

## Execution boundaries

Grant Server **Attach with No role** to allow deployment target selection without
host-wide read access. The minimal target API exposes only ID and name. Server
Viewer is host-wide monitoring access and should be assigned intentionally.
Deployments' own service views remain resource-scoped. Server specifics are not
implicitly inherited by deployments. Stack logs, terminal and delete are checked
separately. Terminal sessions recheck access every five seconds. Update websocket
messages and detailed execution logs require Logs.

Manual procedure stages and their batch expansion use the caller's authority.
Scheduled procedures use their owner group's current grants. Platform scripts
(Actions) require platform administration because the script runtime is a host
administration capability. Group resource ACLs govern platform APIs, not operating
system/container isolation: deploying arbitrary trusted Docker Compose workloads
on a shared Docker host is not a sandbox for hostile code. Separate hosts are
required for untrusted workloads.

GitHub account usernames can be granted to groups for clone/inspection and,
separately, reviewed repository writes. Tokens remain server-side. Effective
provider permissions do not prove the external token has GitHub write scope.
The assistant lists permitted owner groups/targets, preserves the owner in its
review payload and executes under the caller's freshly authenticated identity.
Port conflicts may expose reserved port numbers but not hidden service names,
container IDs or images.

## Migration

Existing resources default to Admins ownership. Existing administrators join
Admins, including membership-management authority. Individual grants, user-wide
permissions, resource base permissions and transparent mode stop applying. No
Legacy or single-member compatibility groups are created. Existing explicitly
configured group grants remain; existing group Write grants retain Delete.
Previously generated compatibility groups are removed by their reserved system
markers on startup; any resources they own transfer to Admins. Ordinary groups
are not removed based on their name. Cleanup is resumable and audited.
Server-specific inheritance is intentionally removed. Existing groups can be
assigned creation and owned-resource policies after migration. Activation is
published only after migration succeeds. `AccessPolicy` stores activation
provenance; `AccessAudit` records resource sharing/ownership changes.

AI budgets remain per user. Group membership does not reset or increase budgets.

## Navigation and global grants

Group-only navigation is derived from the user's effective resource permissions.
A resource entry is shown for readable resources or permitted creation; Attach
alone does not expose Servers or Containers. Settings is available to platform
administrators, or to groups with Alerter access/creation (Alerters tab only).
The sidebar refreshes effective access every 15 seconds. API checks still govern
all direct URLs and operations. Account switching reloads the application.

Global resource grants include other groups' resources and future resources.
They are additive: assigning one shared Deployment does not narrow a global
Deployment grant. The group editor explicitly explains this scope and requires
the group name before saving a global change. Keep global rights empty when only
selected resources should be accessible. UI labels use Deployment for the internal
Stack resource type; the API value stays Stack.

## Page access

Settings → Users → User Groups → a group → Page access configures these gates.
Saving requires the exact group name. Changes are audited; Admins has protected,
explicit page grants. New groups start with the member defaults above.

| Feature | Viewer | Operator | Maintainer |
| --- | --- | --- | --- |
| Dashboard | Authorized summaries and charts | — | — |
| Containers | List, inspect and logs when the resource allows | Start, stop, restart, pause and unpause | Also destroy containers and prune containers/system |
| Terminals | List authorized sessions | Create and connect | Also recreate and delete sessions |

No access hides the sidebar entry and denies its routes/APIs. The highest page
level across memberships is combined with, never substituted for, resource rights.
A Containers Maintainer still needs Server execution permission. A terminal also
needs the target resource's Terminal permission; deleting it needs resource Write.
Deployment-scoped service operations remain governed by the Deployment grants.

The upgrade initializes only groups whose stored document lacks `pages`:
Dashboard Viewer preserves the previous landing-page access; container and terminal
levels are inferred from existing effective resource grants. Existing Server
Operators become Containers Maintainers because they previously could destroy/prune.
Subsequent resource changes do not expand page grants automatically. An explicit
empty map is preserved. Sidebar/routes refresh access every 15 seconds; active
terminal connections recheck authority every five seconds and disconnect on revoke.

## Volume ownership

With group access active, a newly registered volume has one Owner Group. Members
must have both Volumes page access and the corresponding owned-resource role in
that group. A maintainer needs Write on both to create for the group. Server
Attach and Deployment Write checks still apply. Only administrators can change
ownership and explicit shares. The latter use the shared group's Volumes page
level. Existing records without an owner default to Admins and retain their
previous explicit group grants. A transfer changes no files or mounts.

In a deployment's header use Owner Group → Change and confirm its name. This
does not transfer its volumes, revoke separate shares or redeploy containers.

## Member settings

Members can browse Tags, edit their own tags and create tags when enabled.
Alerters requires a resource or creation grant. Providers lists only allowed
GitHub aliases and access levels. Members with deployment creation rights
can add a new HTTPS GitHub credential to an explicit non-system team.
The server creates a unique account and adds only a read grant to the selected
group. All group members can use it. Use a fine-grained GitHub token restricted
to the intended repositories with Contents read-only. The service checks token
format, not upstream scopes. Administrators retain credential access, rotation,
removal, write grants, registry settings and all global settings.

Account labels may repeat. Each member account has a unique alias and a
creation-time username. Deployment selectors display the label, creator,
short suffix, owner group and that group's grant. Older accounts retain
their existing usernames. A group needs its own grant even when a member
has access through another group. Changing the owner clears the draft
selection. Grant the destination group access before transferring a
Git-backed deployment. Existing deployments using unassigned credentials
may need a grant before the next refresh or deploy.
