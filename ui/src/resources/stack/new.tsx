import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Group, Modal, Select, Stack, Text, Textarea, TextInput, Switch, Stepper, SimpleGrid } from "@mantine/core";
import { useRead, useWrite } from "@/lib/hooks";
import ResourceSelector from "@/resources/selector";
import { AccountSelectorConfig } from "@/components/config/account-selector";
import { Types } from "komodo_client";
import classes from "./workflow.module.scss";
import { Plus } from "lucide-react";

export default function NewDeployment({ serverId }: { serverId?: string }) {
  const [opened, setOpened] = useState(false);
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [server, setServer] = useState(serverId ?? "");
  const [mode, setMode] = useState("Git repository");
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("main");
  const [account, setAccount] = useState("");
  const [path, setPath] = useState("compose.yaml");
  const [image, setImage] = useState("");
  const [port, setPort] = useState("");
  const [compose, setCompose] = useState("services:\n  web:\n    image: nginx:alpine\n    ports:\n      - '8080:80'\n");
  const [build, setBuild] = useState(true);
  const [error, setError] = useState("");
  const servers = useRead("ListServers", {}).data;
  useEffect(() => { if (!server && servers?.length === 1) setServer(servers[0].id); }, [server, servers]);
  const { mutateAsync: create, isPending } = useWrite("CreateStack");
  const nav = useNavigate();
  const normalizedRepo = repo.trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
  const validate = () => {
    if (!name.trim() || !server) return "Enter a name and select a server.";
    if (mode === "Git repository" && (!/^[\w.-]+\/[\w.-]+$/.test(normalizedRepo) || !path.trim())) return "Enter owner/repository and the Compose file path.";
    if (mode === "Existing image" && !image.trim()) return "Enter an image, for example nginx:alpine.";
    if (mode === "Existing image" && port && !/^\d{1,5}:\d{1,5}$/.test(port)) return "Port must look like 8080:80 (host:container).";
    if (mode === "Compose editor" && !compose.trim()) return "Enter Compose content.";
    return "";
  };
  const submit = async () => {
    const problem = validate(); if (problem) { setError(problem); return; }
    const config: Partial<Types.StackConfig> = {
      server_id: server, run_build: build, webhook_enabled: false, auto_pull: true,
      ...(mode === "Git repository" ? { repo: normalizedRepo, branch: branch || "main", git_provider: "github.com", git_https: true, git_account: account, file_paths: [path.trim()] }
        : { file_contents: mode === "Compose editor" ? compose : JSON.stringify({ services: { app: { image: image.trim(), restart: "unless-stopped", ...(port ? { ports: [port] } : {}) } } }, null, 2) }),
    };
    try {
      const result = await create({ name: name.trim(), config });
      setOpened(false); nav(`/deployments/${result._id?.$oid}`);
    } catch { setError("Could not create deployment. Check your permissions and whether this name is already used."); }
  };
  return <>
    <Button leftSection={<Plus size={16} />} onClick={() => { setOpened(true); setError(""); setStep(0); }}>New Deployment</Button>
    <Modal opened={opened} onClose={() => setOpened(false)} title="New Deployment" size="lg">
      <Stack gap="lg" className={classes.root}>
        <Stepper active={step} size="sm"><Stepper.Step label="Source" /><Stepper.Step label="Review" /></Stepper>
        {error && <Alert color="red">{error}</Alert>}
        {step === 0 ? <>
          <TextInput label="Name" placeholder="team-website" value={name} onChange={e => setName(e.currentTarget.value)} required />
          <Stack gap={4}><Text size="sm" fw={500}>Deployment server</Text>
          <ResourceSelector type="Server" selected={server} onSelect={setServer} targetProps={{ w: "100%" }} /></Stack>
          <Select label="Application source" data={["Git repository", "Existing image", "Compose editor"]} value={mode} onChange={v => setMode(v!)} allowDeselect={false} />
          {mode === "Git repository" && <>
            <TextInput label="GitHub repository" placeholder="owner/repository or https://github.com/owner/repository" value={repo} onChange={e => setRepo(e.currentTarget.value)} />
            <SimpleGrid cols={{ base: 1, xs: 2 }}><TextInput label="Branch" value={branch} onChange={e => setBranch(e.currentTarget.value)} /><TextInput label="Compose path" value={path} onChange={e => setPath(e.currentTarget.value)} /></SimpleGrid>
            <AccountSelectorConfig id={server} type={server ? "Server" : "None"} accountType="git" provider="github.com" selected={account} onSelect={setAccount} disabled={false} placeholder="None (public repository)" />
            <Text size="sm" c="dimmed">For a private repository, add a Git account in Settings → Providers. Build paths are read from Compose.</Text>
          </>}
          {mode === "Existing image" && <><TextInput label="Image" placeholder="registry/team/app:1.0.0" value={image} onChange={e => setImage(e.currentTarget.value)} /><TextInput label="Published port (optional)" placeholder="8080:80" value={port} onChange={e => setPort(e.currentTarget.value)} /></>}
          {mode === "Compose editor" && <Textarea label="Compose" autosize minRows={8} value={compose} onChange={e => setCompose(e.currentTarget.value)} />}
          <Switch label="Pre Build Images" description="Build before deployment and keep the latest five complete image versions." checked={build} onChange={e => setBuild(e.currentTarget.checked)} />
        </> : <>
          <Text fw={500} className={classes.wrap}>{name} · {servers?.find(s => s.id === server)?.name ?? server}</Text>
          <Text size="sm" className={classes.wrap}>{mode}: {mode === "Git repository" ? `${normalizedRepo} · ${branch} · ${path}` : mode === "Existing image" ? image : "Compose configured in this deployment"}</Text>
          <Text size="sm" c="dimmed">Create saves your configuration. Choose Deploy when ready, then follow progress in Updates and saved versions in History.</Text>
        </>}
        <Group justify="flex-end">
          {step === 1 && <Button variant="default" onClick={() => setStep(0)}>Back</Button>}
          <Button loading={isPending} onClick={step === 1 ? submit : () => { const problem = validate(); setError(problem); if (!problem) setStep(1); }}>{step === 1 ? "Create Deployment" : "Review"}</Button>
        </Group>
      </Stack>
    </Modal>
  </>;
}
