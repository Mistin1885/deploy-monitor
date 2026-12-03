import { useRead } from "@/lib/hooks";
import { containerStateIntention, swarmStateIntention } from "@/lib/color";
import { Types } from "komodo_client";
import { Anchor, Box, Button, Group, Loader, Text } from "@mantine/core";
import { StatusBadge } from "mogh_ui";
import { Box as ServiceIcon } from "lucide-react";
import { Link } from "react-router-dom";
import DeploymentTableLinks from "./table-links";
import classes from "./table.module.scss";

export default function DeploymentTableServices({ deployment }: { deployment: Types.StackListItem }) {
  // Mounted only while expanded. Collapsing removes the polling observer.
  const query = useRead("ListStackServices", { stack: deployment.id }, {
    refetchInterval: 10_000,
  });
  const services: Types.StackService[] = query.data?.length ? query.data :
    deployment.info.services.map((service) => ({ ...service,
      stack_id: deployment.id, state: Types.StackServiceState.Unknown,
    }));
  return <Box id={`deployment-services-${deployment.id}`} className={classes.details}
    role="region" aria-label={`${deployment.name} services`}>
    {query.isPending && <Group gap="xs" py="sm"><Loader size="xs" /><Text size="sm">Loading services…</Text></Group>}
    {query.isError && <Group gap="sm" py="xs">
      <Text size="sm">{query.data ? "Service status could not be refreshed." : "Service status is unavailable."}</Text>
      <Button size="compact-xs" variant="subtle" onClick={() => query.refetch()}>Retry</Button>
    </Group>}
    {!query.isPending && !query.isError && services.length === 0 && <Text size="sm" py="sm">
      No services detected yet. Check the Compose file and source in deployment details.
    </Text>}
    {!!services?.length && <>
      <div className={`${classes.service} ${classes.labels}`} aria-hidden="true">
        <span>Service</span><span>State</span><span>Image</span><span>Ports / link preview</span>
      </div>
      {services.map((service) => {
        const state = service.container?.state ?? service.swarm_service?.State;
        const down = deployment.info.state === Types.StackState.Down;
        const image = service.container?.image ?? service.swarm_service?.Image ?? service.image;
        return <div className={classes.service} key={service.service}>
          <Group gap="xs" wrap="nowrap" miw={0}>
            <ServiceIcon size={16} className={classes.icon} />
            <Anchor component={Link} className={classes.name}
              to={`/deployments/${deployment.id}/service/${encodeURIComponent(service.service)}`}>
              {service.service}
            </Anchor>
          </Group>
          <Box><StatusBadge text={state ?? (down ? "Down" : "Unknown")}
            intent={service.container?.state ? containerStateIntention(service.container.state)
              : service.swarm_service?.State ? swarmStateIntention(service.swarm_service.State)
              : down ? "Neutral" : "Unknown"} /></Box>
          <Text size="sm" className={classes.image} title={image}>{image || "—"}</Text>
          <Box className={classes.ports}>
            {service.container?.ports?.some((port) => port.PublicPort) ? <>
              <Text size="sm">{[...new Set(service.container.ports.filter(port => port.PublicPort).map(port => `${port.PublicPort} → ${port.PrivatePort}/${port.Type ?? 'tcp'}`))].join(', ')}</Text>
              {service.container.state === 'running' && service.container.ports.some(port => port.PublicPort && port.Type === 'tcp') &&
                <DeploymentTableLinks services={[service]} host={deployment.info.port_link_host} unavailable={query.isError} />}
            </> : <Text size="sm">—</Text>}
          </Box>
        </div>;
      })}
    </>}
  </Box>;
}
