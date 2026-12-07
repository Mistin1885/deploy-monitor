import PortalSettings from "./portal";
import { Alert, Badge, Box, Button, Code, Group, NumberInput, Stack, Text } from "@mantine/core";
import { TriangleAlert } from "lucide-react";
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
  const host = "127.0.0.1";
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
    <Text size="sm">Upstreams are reachable only on the deployment host. User access uses the future gateway at 127.0.0.1:9000. Host ports 9000–9100 are reserved.</Text>
    <Stack gap="sm">
      {scan.ports.map(row => {
        const override = overrides.find(p => portKey(p) === portKey(row));
        const selected = override?.published ?? row.published;
        const url = selected && row.protocol === "tcp" ? portUrl(host, selected, row.target) : undefined;
        const reserved = selected != null && selected >= 9000 && selected <= 9100;
        return <Box key={portKey(row)} className="bordered-light" p="md" bdrs="md">
          <div className={classes.portRow}>
            <Stack gap={6} className={classes.wrap}>
              <Group gap="xs"><Text fw={500}>{row.service}</Text><Badge variant="light" color="gray">{row.target}/{row.protocol}</Badge></Group>
              <Code px={6} py={2} className={classes.wrap} w="fit-content">{row.source}</Code>
              {!!row.variables.length && <Text size="xs" c="dimmed">Environment: {row.variables.join(", ")}</Text>}
              <Text size="xs" c="dimmed">Bind after Deploy: 127.0.0.1 (gateway only)</Text>
            </Stack>
            <NumberInput label="Host port" aria-label={`${row.service} ${row.target}/${row.protocol} host port`}
              value={override?.published ?? ""} placeholder={row.published ? String(row.published) : "Automatic"}
              description={override ? "Override on next deploy" : "Using Compose default"} inputWrapperOrder={["label", "input", "description", "error"]}
              error={reserved ? "9000–9100 are reserved for the gateway" : undefined} min={1} max={65535} allowDecimal={false} allowNegative={false} onChange={value => change(row, value)} disabled={disabled} />
            <Stack gap={6} className={`${classes.portLink} ${classes.wrap}`}>
              <Text size="sm" fw={500}>Host-only upstream</Text>
              {url ? <Code style={{overflowWrap:"anywhere",whiteSpace:"normal"}}>{url}</Code>
                : <Text size="sm" c="dimmed">{row.protocol === "udp" ? "Internal UDP endpoint" : "Assigned after Deploy"}</Text>}
              <Text size="xs" c="dimmed">Not reachable through host.docker.internal. Use a shared Docker network for service-to-service calls.</Text>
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
        <Text size="sm">Private and public websites both use the gateway. Container target ports can use 9000–9100; host ports cannot.</Text>
        <Text size="sm">Port conflicts appear in Updates. History preserves saved host ports but still enforces loopback bindings and reserved-port checks.</Text>
      </Stack>
    </details>
  </Stack>;
}
