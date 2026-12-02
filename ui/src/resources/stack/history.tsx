import { ReactNode, useState } from "react";
import { Alert, Badge, Button, Code, Group, Modal, Stack, Table, Text, TextInput } from "@mantine/core";
import { useExecute, usePermissions, useRead } from "@/lib/hooks";
import { useFullStack } from ".";
import { Section } from "mogh_ui";

export default function DeploymentHistory({ id, titleOther }: { id: string; titleOther: ReactNode }) {
  const stack = useFullStack(id);
  const { canExecute } = usePermissions({ type: "Stack", id });
  const action = useRead("GetStackActionState", { stack: id }, { refetchInterval: 3000 }).data;
  const { mutateAsync: deploy, isPending } = useExecute("DeployStack");
  const [version, setVersion] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const entries = stack?.info?.release_history ?? [];
  const busy = isPending || !!action?.deploying;
  const run = async (release?: string) => {
    setError(""); setMessage("");
    try { await deploy({ stack: id, services: [], ...(release ? { release_version: release } : version ? { build_version: version } : {}) }); setSelected(null); setVersion(""); setMessage("Deployment requested. Follow progress in Updates; History refreshes automatically."); }
    catch { setError("Request failed. Check permissions, retained images and the version number. Details are available in Updates."); }
  };
  return <Section titleOther={titleOther}>
    <Stack>
      <Text c="dimmed">Latest five successful complete image sets. Deploying a retained version does not fetch Git, rebuild, or pull newer images.</Text>
      <Alert color="yellow">History restores images and saved Compose settings on the original server. Database contents and files mounted from the host are not rolled back.</Alert>
      {error && <Alert color="red">{error}</Alert>}{message && <Alert color="blue">{message}</Alert>}
      {canExecute && <Group align="end">
        <TextInput label="Next build version (optional)" placeholder="Automatic · e.g. 1.0.0" value={version} onChange={e => setVersion(e.currentTarget.value)} error={!!version && !/^\d+\.\d+\.\d+$/.test(version) ? "Use major.minor.patch" : undefined} />
        <Button disabled={busy || !stack?.config?.run_build || (!!version && !/^\d+\.\d+\.\d+$/.test(version))} onClick={() => setSelected("")}>Build & Deploy</Button>
        {!stack?.config?.run_build && <Text size="sm" c="dimmed">Enable Pre Build Images in Config to create versions.</Text>}
      </Group>}
      <Table.ScrollContainer minWidth={720}><Table striped highlightOnHover><Table.Thead><Table.Tr><Table.Th>Version</Table.Th><Table.Th>Built</Table.Th><Table.Th>Commit</Table.Th><Table.Th>Images</Table.Th><Table.Th>Action</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>{entries.map(entry => <Table.Tr key={entry.sequence}>
          <Table.Td><Group gap="xs"><Text fw={600}>{entry.version}</Text>{stack?.info?.deployed_release === entry.version && <Badge color="green">Current</Badge>}</Group></Table.Td>
          <Table.Td>{new Date(entry.created_at).toLocaleString()}</Table.Td>
          <Table.Td><Code title={entry.commit_hash}>{entry.commit_hash?.slice(0, 12) ?? "No Git source"}</Code></Table.Td>
          <Table.Td><Text size="sm">{Object.keys(entry.images).join(", ")}</Text></Table.Td>
          <Table.Td><Button size="xs" variant="light" disabled={!canExecute || busy || entry.server_id !== stack?.config?.server_id} onClick={() => setSelected(entry.version)}>Deploy version</Button></Table.Td>
        </Table.Tr>)}</Table.Tbody></Table></Table.ScrollContainer>
      {!entries.length && <Text c="dimmed">No retained builds yet. Enable Pre Build Images and deploy the complete application to create the first version.</Text>}
      <Modal opened={selected !== null} onClose={() => setSelected(null)} title={selected ? `Deploy ${selected}` : "Build & Deploy"}>
        <Stack><Text>{selected ? `Replace the running image set of ${stack?.name} with version ${selected}?` : `Build the configured source and deploy ${stack?.name}?`}</Text><Text size="sm" c="dimmed">Services may briefly restart. Persistent application data is retained.</Text><Button loading={isPending} disabled={busy} onClick={() => run(selected || undefined)}>Confirm deployment</Button></Stack>
      </Modal>
    </Stack>
  </Section>;
}
