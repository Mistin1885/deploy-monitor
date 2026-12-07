# Service Hub integration (Deploy Monitor side)

Service Hub is optional. Deploy Monitor never calls its API, probes its health,
creates Cloudflare DNS records, or waits for it during create/deploy/down/delete.
Hub polls the catalog and creates its own availability/lifecycle notifications.
No Hub outage creates Deploy Monitor Alerts, failed Updates, error toasts or
health failures. Genuine local validation, database or Docker failures still fail.

## Configuration and API

Set `PORTAL_BASE_DOMAIN=example.com` in the host-local `servicemonitor/.env`.
Omit scheme, port and path. Missing/invalid domain disables derived public URLs,
not Deploy Monitor startup or deployment. `prepare.py` creates one private
`PORTAL_CATALOG_TOKEN` if absent (never prints it). Rotate/revoke it by replacing
it/setting it empty and recreating Core. Use a random value of at least 32 bytes.
This token has only `portal:read` capability; it is not an application notification
token, user identity, or management credential. Never put it in frontend code.

```
GET /api/portal/catalog
Authorization: Bearer <PORTAL_CATALOG_TOKEN>
```

This precise GET/HEAD route is available to service peers outside the management
LAN allowlist, with mandatory token authentication. POST, neighboring paths and
management routes remain restricted. Settings/preview use existing user auth and
resource permissions and retain the management ingress restriction.
`/api/deployments/links` remains backward compatible.

The catalog is an unpaginated versioned envelope with `complete`, `snapshot_at`,
non-secret `settings`, and `deployments`. Include all saved deployments, including
stopped, unconfigured and `portal_enabled=false` records. Only successful complete
snapshots can establish deletion; Hub should confirm absence twice. Preserve the
last successful snapshot on timeouts, 401/403, 5xx or parse failure. `snapshot_at`
is assembly time, not the time Docker was observed; `observed_at=null` explicitly
acknowledges that the existing monitor has no per-observation timestamp.
`runtime_status=running` is not an HTTP health check. API read failures must not be
converted to an empty successful catalog.

Portal-only fields are annotated in Rust types and local OpenAPI `/docs`:

- `portal_enabled`: Hub visibility/routing intent, never container lifecycle.
- `portal_endpoints`: persistent endpoint IDs, service/target port, protocol,
  subdomain, `private`/`public`, primary. Blank subdomain is an unpublished draft.
- `public_url`: `https://<subdomain>.<PORTAL_BASE_DOMAIN>`, not external verification.
- `upstream_url`: only a confirmed running IPv4 loopback host binding for the
  selected endpoint; null when disabled, stopped, unknown, ambiguous or exposed.
- `gateway_only`: desired setting applied at Deploy, not proof about old containers.
- `hub_notify_services`: opt-in services attached to internal notification network.

New deployments default portal visibility and gateway-only networking on. Legacy
records deserialize both off; saving unrelated settings never migrates networking.
Copy uses new IDs, blank subdomains and private routes. Subdomains are normalized,
reserved names rejected, and unique keys are enforced by MongoDB (including races).
Only admins may newly expose direct host ports or create/change public routes.
The internal derived `portal_subdomains` field cannot be independently controlled.

## Same-host traffic and bypass assessment

Cloudflare protects requests through its hostname, not every listening host port.
`0.0.0.0:18080` or `[::]:18080` can be reached directly whenever the client has a
network path to the host; a private RFC1918 IP prevents public Internet routing,
but does not protect against reachable LAN clients. Tunnel does not close ports.

Managed applications remain on Compose bridge networks. Gateway-only deployment
rewrites ALL published ports in the resolved Compose overlay to `127.0.0.1`,
including secondary HTTP, metrics, database and UDP ports. Repository files and
original settings are not rewritten. The isolated overlay lives in existing
private periphery storage. A source/config save alone does not modify containers.
Both private and public hostnames use this same loopback ingress protection.

The future Nginx gateway runs with Linux `network_mode: host` and listens only on
an explicit loopback address (e.g. `127.0.0.1:19080`). cloudflared must share the
host network or run on the host to reach it. No gateway `ports:` mapping applies
in host mode. All workload `network_mode` overrides (host/none/service/container)
are rejected for managed gateway/notification networking. Never set every app to
host mode: application `0.0.0.0` would become a host listener, bypassing mappings.
Applications inside their bridge containers should still listen on `0.0.0.0`.

Before deploying, Periphery checks Docker Engine >=28 (older releases have a
localhost-publish L2 bypass), Compose network drivers/options, and existing named
Docker networks. Routed/nat-unprotected modes, trusted direct-routing interfaces,
unreviewed external networks and elevated workload capabilities are rejected for
gateway-managed workloads. Current published bindings are reported separately
from requested policy. History restore preserves immutable image ID checks and
historical host ports, but applies CURRENT gateway/network protection to a new
private overlay without changing the retained snapshot.

This is not a full host firewall audit. The host administrator must keep daemon
`allow-direct-routing` disabled, ordinary NAT bridges, and avoid external routes
into container subnets. Arbitrary host processes, host-network containers, Docker
socket access and privileged workloads are outside this protection. No firewall
or Docker daemon setting is silently changed. Test from another LAN host before
claiming the complete external path is protected. A local/Docker-bridge probe is
not equivalent to that remote check.

## Internal notification path (future Hub receiver)

Select app services under Ports & Links → Services allowed to send Hub notifications.
On the next Deploy, Periphery creates/verifies the external-to-Compose Docker
network `service-hub-notify` as an **internal bridge**, then attaches those services.
It retains their existing application networks/outbound connectivity. Compose down
must not delete this shared external network. No Hub container must already exist.
No `depends_on`, HTTP health check or delivery attempt to Hub is introduced.

Selected services get these non-secret variables:

```
SERVICE_HUB_NOTIFY_URL=http://service-hub-notify:8080/api/v1/notifications
SERVICE_HUB_DEPLOYMENT_ID=<deployment ID>
```

They supply their own Hub-issued `SERVICE_HUB_NOTIFY_TOKEN` via existing secure
Environment/secret mechanisms when the receiver exists. Per-service authorization,
allowed recipients, idempotency/event IDs, quotas and token rotation belong to Hub.
No single global notification secret is injected into all apps.

The future Hub receiver must join this existing network with alias
`service-hub-notify`, listen on container port 8080 and declare **no published
ports**. Keep this receiver endpoint out of the public Nginx routes, including
public aliases. Put frontend/admin APIs on separate routes/listeners. Do not expose
an unauthenticated notification endpoint through Cloudflare or a host IP.

Example receiver networking contract (not a runnable Hub implementation):

```yaml
services:
  notifications:
    image: YOUR_FUTURE_HUB_IMAGE
    networks:
      hub_notifications:
        aliases: [service-hub-notify]
    # No ports. 'expose' is optional metadata, not an access control.
networks:
  hub_notifications:
    external: true
    name: service-hub-notify
```

This shared bridge is intended for trusted same-host workloads, not hostile tenant
isolation: peers may reach each other's container listeners. Restrict selected
services, use scoped tokens at the receiver, and never rely on the network alone
for user/recipient authorization. Existing host-network workloads require explicit
migration to bridge networking to opt into this integration.

Notification code must treat missing URL/token or receiver unavailability as an
optional skipped delivery. Use bounded timeout/retries; do not fail the main task,
startup, readiness or deployment. Hub itself is not implemented in this repository.

## Verification

The source build runs Rust route/token/network-policy tests, UI checks, and AI
assistant tests. Host verification creates only temporary probe deployments,
checks missing-Hub startup, live loopback bindings and private-network membership,
and checks that the read token cannot access management APIs. It removes only its
own probe resources. Existing deployments and runtime data are preserved.

Official references:
- https://docs.docker.com/engine/network/port-publishing/
- https://docs.docker.com/engine/network/drivers/host/
- https://docs.docker.com/compose/how-tos/networking/
- https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/
