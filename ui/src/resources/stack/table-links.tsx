import { Anchor, Group, Stack, Text, Tooltip } from '@mantine/core';
import { ExternalLink } from 'lucide-react';
import { Types } from 'komodo_client';
import { livePortLinks } from './port-mapping';

export default function DeploymentTableLinks({ services, host, unavailable = false }: {
  services: Types.StackService[]; host?: string; unavailable?: boolean;
}) {
  const links = unavailable ? [] : livePortLinks(services, host || window.location.hostname);
  if (!links.length) return <Text size="sm" title={unavailable ? 'Service status is unavailable' : 'No running services with published TCP ports'}>—</Text>;
  return <Stack gap={4}>
    {links.map(link => <Tooltip key={`${link.service}:${link.url}`} multiline maw={320}
      label={`${link.url}${link.localOnly ? ' · Bound to loopback: accessible only on the deployment host.' : ''}`}>
      <Anchor href={link.url} target="_blank" rel="noopener noreferrer" size="sm" w="fit-content" c="var(--mantine-color-text)"
        aria-label={`Open ${link.service} at ${link.url}`} onClick={event => event.stopPropagation()}>
        <Group component="span" gap={5} wrap="nowrap"><span>{link.service}:{link.port}</span><ExternalLink size={12} aria-hidden="true" /></Group>
      </Anchor>
    </Tooltip>)}
  </Stack>;
}
