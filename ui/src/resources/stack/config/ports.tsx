import PortalSettings from "./portal";
import { Alert, Anchor, Badge, Box, Button, Code, Group, NumberInput, Stack, Text, TextInput } from "@mantine/core";
import { ExternalLink, TriangleAlert } from "lucide-react";
import { Types } from "komodo_client";
import { portKey, portUrl, scanPorts } from "../port-mapping";
import classes from "../workflow.module.scss";

export default function DeploymentPorts({ config, info, disabled, set }: { config: Types.StackConfig; info?: Types.StackInfo; disabled: boolean; set: (patch: Partial<Types.StackConfig>) => void }) {
  const paths = config.file_paths?.length ? config.file_paths : ["compose.yaml"];
  const remote = config.files_on_host || config.repo || config.linked_repo;
  const contents = remote ? info?.remote_contents?.find(f => f.path === paths[0])?.contents : config.file_contents;
  const scan = paths.length > 1
    ? { ports: [], warnings: ["Multiple Compose files are configured. Edit ports in the source files; merged settings cannot be previewed here."] }
    : contents ? scanPorts(contents, config.environment)
    : { ports: [], warnings: ["Compose is not available yet. Save your source settings, then check the file in Info."] };
  const overrides = config.port_overrides ?? [];
  const host = config.port_link_host || window.location.hostname;
  const stale = overrides.filter(p => !scan.ports.some(row => portKey(row) === portKey(p)));
  const change = (row: typeof scan.ports[number], value: string | number) => {
    const rest = overrides.filter(p => portKey(p) !== portKey(row));
    set({ port_overrides: value === "" ? rest : [...rest, { service: row.service, target: row.target, protocol: row.protocol, published: Number(value) }] });
  };
  return <Stack gap="lg" className={classes.root}>
    <Text size="sm" c="dimmed">Choose the host ports for this deployment. Save your changes, then Deploy to apply them.</Text>
    {scan.warnings.map((warning, i) => <Alert color="orange" icon={<TriangleAlert size={18} />} title="Check Compose" key={i}>{warning}</Alert>)}
    {!!stale.length && <Alert color="red" icon={<TriangleAlert size={18} />} title="Unmatched port overrides">
      <Stack gap="sm"><Text size="sm">{stale.length} override(s) no longer match Compose. Remove them before configuring new ports.</Text>
        <Button w="fit-content" size="xs" variant="light" color="red" disabled={disabled} onClick={() => set({ port_overrides: overrides.filter(p => !stale.includes(p)) })}>Remove unmatched</Button>
      </Stack>
    </Alert>}
    <TextInput label="Link host" description="Server IP or hostname for preview links. Leave blank to use this browser's host." maw={520}
      value={config.port_link_host ?? ""} placeholder={window.location.hostname} onChange={e => set({ port_link_host: e.currentTarget.value.trim() })} disabled={disabled}
      error={host && !portUrl(host, 80, 80) ? "Enter an IP or hostname without a scheme, path or port." : undefined} />
    <Stack gap="sm">
      {scan.ports.map(row => {
        const override = overrides.find(p => portKey(p) === portKey(row));
        const selected = override?.published ?? row.published;
        const url = selected && row.protocol === "tcp" ? portUrl(host, selected, row.target) : undefined;
        const localOnly = row.hostIp === "127.0.0.1" || row.hostIp === "::1";
        return <Box key={portKey(row)} className="bordered-light" p="md" bdrs="md">
          <div className={classes.portRow}>
            <Stack gap={6} className={classes.wrap}>
              <Group gap="xs"><Text fw={500}>{row.service}</Text><Badge variant="light" color="gray">{row.target}/{row.protocol}</Badge></Group>
              <Code px={6} py={2} className={classes.wrap} w="fit-content">{row.source}</Code>
              {!!row.variables.length && <Text size="xs" c="dimmed">Environment: {row.variables.join(", ")}</Text>}
              <Text size="xs" c="dimmed">Bind after Deploy: {config.gateway_only ? "127.0.0.1 (gateway only)" : row.hostIp || "All interfaces"}</Text>
            </Stack>
            <NumberInput label="Host port" aria-label={`${row.service} ${row.target}/${row.protocol} host port`}
              value={override?.published ?? ""} placeholder={row.published ? String(row.published) : "Automatic"}
              description={override ? "Override on next deploy" : "Using Compose default"} inputWrapperOrder={["label", "input", "description", "error"]}
              min={1} max={65535} allowDecimal={false} allowNegative={false} onChange={value => change(row, value)} disabled={disabled} />
            <Stack gap={6} className={`${classes.portLink} ${classes.wrap}`}>
              <Text size="sm" fw={500}>Link preview</Text>
              {url ? <Anchor href={url} target="_blank" rel="noopener noreferrer" size="sm" className={classes.link}>{url} <ExternalLink size={12} aria-hidden="true" /></Anchor>
                : <Text size="sm" c="dimmed">{row.protocol === "udp" ? "Use a UDP client to connect." : "Assign a host port to preview a link."}</Text>}
              {localOnly && !config.gateway_only && <Text size="xs" c="light-dark(var(--mantine-color-orange-9), var(--mantine-color-orange-4))">Local access only. Change host_ip in Compose to allow LAN access.</Text>}
            </Stack>
          </div>
        </Box>;
      })}
    </Stack>
    {!scan.ports.length && !scan.warnings.length && <Text size="sm" c="dimmed">No published ports. Add a ports entry to Compose to configure access here.</Text>}
    <PortalSettings config={config} contents={contents} disabled={disabled} set={set} />
    <details className={classes.details}><summary>How port overrides work</summary>
      <Stack gap="xs" mt="xs">
        <Text size="sm">Leave a host port blank to use Compose. Overrides do not edit source files or environment variables.</Text>
        <Text size="sm">Link host only changes preview links, not the listening address. Use the deployment server's reachable address. Links do not confirm that a service is running; non-HTTP services need their own client.</Text>
        <Text size="sm">Port conflicts appear in Updates. Restoring a History version also restores its saved port settings.</Text>
      </Stack>
    </details>
  </Stack>;
}
