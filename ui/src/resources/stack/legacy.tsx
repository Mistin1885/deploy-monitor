import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Alert, Button, Checkbox, Group, Modal, Select, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { usePermissions, useRead, useWrite } from "@/lib/hooks";

// A migration aid, not a second deployment workflow. Existing containers are never stopped here.
export default function LegacyDeploymentImport() {
  const { canCreate } = usePermissions({ type: "Stack", id: "" });
  const legacy = useRead("ListDeployments", {}, { enabled: canCreate }).data ?? [];
  const [opened, setOpened] = useState(false);
  const [id, setId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [compose, setCompose] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [error, setError] = useState("");
  const item = legacy.find(d => d.id === id);
  const detail = useRead("GetDeployment", { deployment: id ?? "" }, { enabled: !!id }).data;
  const { mutateAsync: create, isPending } = useWrite("CreateStack");
  const nav = useNavigate();
  if (!legacy.length || !canCreate) return null;
  const draft = () => {
    if (!detail?.config || !item) return;
    const c = detail.config;
    const lines = (s?: string) => (s ?? "").split("\n").map(s => s.trim()).filter(s => s && !s.startsWith("#"));
    const env = Object.fromEntries(lines(c.environment).map(line => { const m = line.match(/^([^=:]+)[=:]\s?(.*)$/); return m ? [m[1].trim(), m[2]] : [line, ""]; }));
    const service = { image: item.info.image, restart: c.restart ?? "unless-stopped", environment: env, volumes: lines(c.volumes), ...(c.network === "host" ? { network_mode: "host" } : { ports: lines(c.ports) }), ...(c.command ? { command: c.command } : {}) };
    setCompose(JSON.stringify({ services: { app: service } }, null, 2)); setName(`${item.name}-managed`); setReviewed(false);
  };
  return <>
    <Stack className="bordered-light" p="md" bdrs="md" gap="sm">
      <Text fw={500}>Existing services</Text>
      <Group justify="space-between"><Text size="sm" c="dimmed" style={{ flex: "1 1 240px" }}>{legacy.length} single-container service(s) available to import. Existing containers keep running.</Text><Button variant="light" onClick={() => setOpened(true)}>Import existing service</Button></Group>
    </Stack>
    <Modal opened={opened} onClose={() => setOpened(false)} title="Convert existing service" size="xl"><Stack>
      <Select label="Existing service" data={legacy.map(d => ({ value: d.id, label: d.name }))} value={id} onChange={v => { setId(v); setCompose(""); setReviewed(false); }} />
      {item && <Button component={Link} to={`/legacy-deployments/${id}`} variant="subtle">Manage existing container</Button>}
      <Button disabled={!detail || !!item?.info.swarm_id} onClick={draft}>Prepare Compose draft</Button>
      {!!item?.info.swarm_id && <Alert color="yellow">Swarm services require manual migration to a Server.</Alert>}
      {compose && <>
        <Alert color="yellow">Review ports, volumes, network, labels and any extra Docker arguments before creating. Custom network and extra arguments need manual translation. This copies the current image; future source builds should be configured with a repository and Compose. Stop the old container before deploying the replacement if it uses the same ports.</Alert>
        <TextInput label="New deployment name" value={name} onChange={e => setName(e.currentTarget.value)} />
        <Textarea label="Compose draft" autosize minRows={10} value={compose} onChange={e => { setCompose(e.currentTarget.value); setReviewed(false); }} />
        <Checkbox label="I have reviewed this draft and its storage / port settings." checked={reviewed} onChange={e => setReviewed(e.currentTarget.checked)} />
        {error && <Alert color="red">{error}</Alert>}
        <Button loading={isPending} disabled={!reviewed || !name.trim()} onClick={async () => { try { const result = await create({ name, config: { server_id: item?.info.server_id, file_contents: compose, run_build: true, auto_pull: false, webhook_enabled: false } }); nav(`/deployments/${result._id?.$oid}`); } catch { setError("Could not create deployment. Check the name and your permissions."); } }}>Create reviewed deployment</Button>
      </>}
    </Stack></Modal>
  </>;
}
