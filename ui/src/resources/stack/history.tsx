import { StorageAdvice } from "./storage-advice";
import { ReactNode, useState } from "react";
import { Alert, Badge, Button, Code, Group, Modal, Stack, Table, Text, TextInput } from "@mantine/core";
import { useExecute, usePermissions, useRead } from "@/lib/hooks";
import { useFullStack } from ".";
import { Section } from "mogh_ui";
import classes from "./workflow.module.scss";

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
    <Stack gap="lg" className={classes.root}>
      <Stack gap={4}><Text fw={500}>Build history</Text><Text size="sm" c="dimmed">The latest five complete image versions. Redeploy a saved version without rebuilding.</Text></Stack>
      {error && <Alert color="red">{error}</Alert>}{message && <Alert color="blue">{message}</Alert>}
      {canExecute && <Stack gap={6} maw={560}>
        <Text component="label" htmlFor={`stack-${id}-version`} size="sm" fw={500}>Next version</Text>
        <div className={classes.fileEntry}>
          <TextInput id={`stack-${id}-version`} aria-label="Next version" placeholder="Automatic · e.g. 1.0.0" value={version} onChange={e => setVersion(e.currentTarget.value)} error={!!version && !/^\d+\.\d+\.\d+$/.test(version) ? "Use major.minor.patch" : undefined} />
          <Button disabled={busy || !stack?.config?.run_build || (!!version && !/^\d+\.\d+\.\d+$/.test(version))} onClick={() => setSelected("")}>Build & Deploy</Button>
        </div>
        <Text size="xs" c="dimmed">{stack?.config?.run_build ? "Leave blank to increment the version automatically." : "Enable Pre Build Images in Config to create versions."}</Text>
      </Stack>}
      <Table.ScrollContainer minWidth={720}><Table highlightOnHover verticalSpacing="sm"><Table.Thead><Table.Tr><Table.Th>Version</Table.Th><Table.Th>Built</Table.Th><Table.Th>Commit</Table.Th><Table.Th>Images</Table.Th><Table.Th>Action</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>{entries.map(entry => <Table.Tr key={entry.sequence}>
          <Table.Td><Group gap="xs"><Text fw={600}>{entry.version}</Text>{stack?.info?.deployed_release === entry.version && <Badge color="green">Current</Badge>}</Group></Table.Td>
          <Table.Td>{new Date(entry.created_at).toLocaleString("en-US")}</Table.Td>
          <Table.Td><Code px={6} py={2} title={entry.commit_hash}>{entry.commit_hash?.slice(0, 12) ?? "No Git source"}</Code></Table.Td>
          <Table.Td><Text size="sm" className={classes.wrap}>{Object.keys(entry.images).join(", ")}</Text></Table.Td>
          <Table.Td><Button size="xs" variant="light" disabled={!canExecute || busy || entry.server_id !== stack?.config?.server_id} onClick={() => setSelected(entry.version)}>Deploy version</Button></Table.Td>
        </Table.Tr>)}</Table.Tbody></Table></Table.ScrollContainer>
      {!entries.length && <Text c="dimmed">No retained builds yet. Enable Pre Build Images and deploy the complete application to create the first version.</Text>}
      <details className={classes.details}><summary>What does a restore include?</summary><Text size="sm" mt="xs">Saved images and Compose settings are restored on the original server, without fetching Git or pulling newer images. Database contents and host-mounted files are not rolled back.</Text></details>
      <Modal opened={selected !== null} onClose={() => setSelected(null)} title={selected ? `Deploy ${selected}` : "Build & Deploy"}>
        <Stack><StorageAdvice /><Text>{selected ? `Replace the running image set of ${stack?.name} with version ${selected}?` : `Build the configured source and deploy ${stack?.name}?`}</Text><Text size="sm" c="dimmed">Services may briefly restart. Database contents and host-mounted files are not rolled back.</Text><Button loading={isPending} disabled={busy} onClick={() => run(selected || undefined)}>Confirm deployment</Button></Stack>
      </Modal>
    </Stack>
  </Section>;
}
