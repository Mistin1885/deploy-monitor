import { access, useAccess } from "@/components/permissions/access-api";
import { useQuery } from "@tanstack/react-query";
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
  const policy = useAccess().data;
  const ownerGroups = policy?.groups.filter(g => g.create?.includes("Stack") && (typeof g.owned === "string" ? g.owned !== "None" : !!g.owned && g.owned.level !== "None")) ?? [];
  const [ownerGroup, setOwnerGroup] = useState<string | null>(null);
  const selectedGroup = ownerGroup ?? (ownerGroups.length === 1 ? ownerGroups[0]._id?.$oid : null);
  const legacyServers = useRead("ListServers", {}, {enabled:policy?.active === false}).data;
  const targets = useQuery({queryKey:["access-targets"],queryFn:()=>access<Array<{id:string;name:string}>>("targets"),enabled:!!policy?.active}).data;
  const servers = policy?.active ? targets : legacyServers;
  useEffect(() => { if (!server && servers?.length === 1) setServer(servers[0].id); }, [server, servers]);
  const { mutateAsync: create, isPending } = useWrite("CreateStack");
  const nav = useNavigate();
  const normalizedRepo = repo.trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
  const validate = () => {
    if (policy?.active && (!selectedGroup || !ownerGroups.some(g => g._id?.$oid === selectedGroup))) return "Select an owner group with creation permission.";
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
      const result = await create({ name: name.trim(), config, ...{owner_group_id:selectedGroup} });
      setOpened(false); nav(`/deployments/${result._id?.$oid}`);
    } catch { setError("Could not create deployment. Check your permissions and whether this name is already used."); }
  };
  if (!policy || (policy.active && ownerGroups.length === 0)) return null;
  return <>
    <Button leftSection={<Plus size={16} />} onClick={() => { setOpened(true); setError(""); setStep(0); }}>New Deployment</Button>
    <Modal opened={opened} onClose={() => setOpened(false)} title="New Deployment" size="lg">
      <Stack gap="lg" className={classes.root}>
        <Stepper active={step} size="sm"><Stepper.Step label="Source" /><Stepper.Step label="Review" /></Stepper>
        {error && <Alert color="red">{error}</Alert>}
        {step === 0 ? <>
          {policy?.active && <Select label="Owner Group" data={ownerGroups.map(g => ({value:g._id!.$oid,label:g.name}))} value={selectedGroup} onChange={setOwnerGroup} required />}
          <TextInput label="Name" placeholder="team-website" value={name} onChange={e => setName(e.currentTarget.value)} required />
          <Stack gap={4}><Text size="sm" fw={500}>Deployment server</Text>
          {policy?.active ? <Select aria-label="Deployment server" data={(servers ?? []).map(s => ({value:s.id,label:s.name}))} value={server} onChange={v => setServer(v ?? "")} placeholder="Select an allowed server" /> : <ResourceSelector type="Server" selected={server} onSelect={setServer} targetProps={{ w: "100%" }} />}</Stack>
          <Select label="Application source" data={["Git repository", "Existing image", "Compose editor"]} value={mode} onChange={v => setMode(v!)} allowDeselect={false} />
          {mode === "Git repository" && <>
            <TextInput label="GitHub repository" placeholder="owner/repository or https://github.com/owner/repository" value={repo} onChange={e => setRepo(e.currentTarget.value)} />
            <SimpleGrid cols={{ base: 1, xs: 2 }}><TextInput label="Branch" value={branch} onChange={e => setBranch(e.currentTarget.value)} /><TextInput label="Compose path" value={path} onChange={e => setPath(e.currentTarget.value)} /></SimpleGrid>
            <AccountSelectorConfig id={server} type={server ? "Server" : "None"} accountType="git" provider="github.com" selected={account} onSelect={setAccount} disabled={false} placeholder="None (public repository)" />
            <Text size="sm" c="dimmed">For a private repository, use a Git account assigned to your group or ask an administrator to configure one. Build paths are read from Compose.</Text>
          </>}
          {mode === "Existing image" && <><TextInput label="Image" placeholder="registry/team/app:1.0.0" value={image} onChange={e => setImage(e.currentTarget.value)} /><TextInput label="Published port (optional)" placeholder="8080:80" value={port} onChange={e => setPort(e.currentTarget.value)} /></>}
          {mode === "Compose editor" && <Textarea label="Compose" autosize minRows={8} value={compose} onChange={e => setCompose(e.currentTarget.value)} />}
          <Switch label="Pre Build Images" description="Build before deployment and keep the latest five complete image versions." checked={build} onChange={e => setBuild(e.currentTarget.checked)} />
        </> : <>
          {policy?.active && <Text size="sm">Owner Group: {ownerGroups.find(g => g._id?.$oid === selectedGroup)?.name}</Text>}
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
