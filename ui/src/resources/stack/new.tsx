import { StorageAdvice } from "./storage-advice";
import { access, useAccess } from "@/components/permissions/access-api";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Group, Modal, Select, Stack, Text, Textarea, TextInput, Switch, Stepper, SimpleGrid } from "@mantine/core";
import { useUser, useRead, useWrite } from "@/lib/hooks";
import ResourceSelector from "@/resources/selector";
import { AccountSelectorConfig } from "@/components/config/account-selector";
import { Types } from "komodo_client";
import classes from "./workflow.module.scss";
import { Plus } from "lucide-react";
import ScriptSetup, { ScriptPrepared, ScriptSummary, scriptPatch } from './script-setup';

export default function NewDeployment({ serverId }: { serverId?: string }) {
  const [opened, setOpened] = useState(false);
  const [step, setStep] = useState(0);
  const [deploymentType, setDeploymentType] = useState('application');
  const [script, setScript] = useState<ScriptPrepared>();
  const isScript = deploymentType === 'script_web';
  const reviewStep = isScript ? 2 : 1;
  const [name, setName] = useState("");
  const [server, setServer] = useState(serverId ?? "");
  const [mode, setMode] = useState("Git repository");
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("main");
  const [account, setAccount] = useState("");
  const [path, setPath] = useState("docker-compose.yml");
  const [image, setImage] = useState("");
  const [port, setPort] = useState("");
  const [compose, setCompose] = useState("services:\n  web:\n    image: nginx:alpine\n    ports:\n      - '8080:80'\n");
  const admin = useUser().data?.admin;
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
    if (mode === "Git repository" && (!/^[\w.-]+\/[\w.-]+$/.test(normalizedRepo) || (!isScript && !path.trim()))) return "Enter owner/repository and the Compose file path.";
    if (mode === "Existing image" && !image.trim()) return "Enter an image, for example nginx:alpine.";
    if (mode === "Existing image" && port && !/^\d{1,5}:\d{1,5}$/.test(port)) return "Port must look like 8080:80 (host:container).";
    if (mode === "Compose editor" && !compose.trim()) return "Enter Compose content.";
    return "";
  };
  const confirmStorage = admin && !isScript && mode === "Compose editor" && /["']?volumes["']?\s*:/.test(compose);
  const submit = async () => {
    const problem = validate(); if (problem) { setError(problem); return; }
    if (isScript && !script) { setError('Prepare the script settings first.'); return; }
    const config: Partial<Types.StackConfig> = {
      server_id: server, run_build: build, webhook_enabled: false, auto_pull: true,
      ...(mode === "Git repository" ? { repo: normalizedRepo, branch: branch || "main", git_provider: "github.com", git_https: true, git_account: account, file_paths: [path.trim()] }
        : { file_contents: mode === "Compose editor" ? compose : JSON.stringify({ services: { app: { image: image.trim(), restart: "unless-stopped", ...(port ? { ports: [port] } : {}) } } }, null, 2) }),
    };
    if (isScript && script) Object.assign(config, scriptPatch(script), { auto_pull: false, auto_update: false });
    try {
      const result = await create({ name: name.trim(), config, ...{owner_group_id:selectedGroup} });
      setOpened(false); nav(`/deployments/${result._id?.$oid}`);
    } catch { setError("Could not create deployment. Check your permissions and whether this name is already used."); }
  };
  if (!policy || (policy.active && ownerGroups.length === 0)) return null;
  return <>
    <Button leftSection={<Plus size={16} />} onClick={() => { setOpened(true); setError(""); setStep(0); }}>New Deployment</Button>
    <Modal opened={opened} onClose={() => setOpened(false)} title="New Deployment" size={isScript ? 'min(1100px, 96vw)' : 'lg'}>
      <Stack gap="lg" className={classes.root}>
        <Stepper active={step} size="sm"><Stepper.Step label="Source" />{isScript && <Stepper.Step label="Tool setup" />}<Stepper.Step label="Review" /></Stepper>
        {error && <Alert color="red">{error}</Alert>}
        {step === 0 ? <>
          <Select label="Deployment type" value={deploymentType} allowDeselect={false} data={[{value:'application',label:'Application'},{value:'script_web',label:'Script Web App'}]} onChange={v => { setDeploymentType(v!); setScript(undefined); if (v === 'script_web') setMode('Git repository'); }} description={isScript ? 'Create one website for selected Python and Bash tools. Docker and Gradio files are generated for you.' : 'Deploy an existing website or service.'} />
          {policy?.active && <Select label="Owner Group" data={ownerGroups.map(g => ({value:g._id!.$oid,label:g.name}))} value={selectedGroup} onChange={value => {setOwnerGroup(value); setAccount(""); setScript(undefined);}} required />}
          <TextInput label="Name" placeholder="team-website" value={name} onChange={e => setName(e.currentTarget.value)} required />
          <Stack gap={4}><Text size="sm" fw={500}>Deployment server</Text>
          {policy?.active ? <Select aria-label="Deployment server" data={(servers ?? []).map(s => ({value:s.id,label:s.name}))} value={server} onChange={v => setServer(v ?? "")} placeholder="Select an allowed server" /> : <ResourceSelector type="Server" selected={server} onSelect={setServer} targetProps={{ w: "100%" }} />}</Stack>
          <Select label="Application source" data={isScript ? ['Git repository'] : ["Git repository", "Existing image", "Compose editor"]} value={mode} onChange={v => setMode(v!)} allowDeselect={false} />
          {mode === "Git repository" && <>
            <TextInput label="GitHub repository" placeholder="owner/repository or https://github.com/owner/repository" value={repo} onChange={e => setRepo(e.currentTarget.value)} />
            <SimpleGrid cols={{ base: 1, xs: 2 }}><TextInput label="Branch" value={branch} onChange={e => setBranch(e.currentTarget.value)} />{!isScript && <TextInput label="Compose path" value={path} onChange={e => setPath(e.currentTarget.value)} />}</SimpleGrid>
            <AccountSelectorConfig ownerGroup={policy?.active ? selectedGroup ?? null : undefined} id={server} type={server ? "Server" : "None"} accountType="git" provider="github.com" selected={account} onSelect={value => {setAccount(value); setScript(undefined);}} disabled={false} placeholder="None (public repository)" />
            <Text size="sm" c="dimmed">For a private repository, select a group account or add one in Settings → Providers. Build paths are read from Compose.</Text>
          </>}
          {mode === "Existing image" && <><TextInput label="Image" placeholder="registry/team/app:1.0.0" value={image} onChange={e => setImage(e.currentTarget.value)} /><TextInput label="Published port (optional)" placeholder="8080:80" value={port} onChange={e => setPort(e.currentTarget.value)} /></>}
          {mode === "Compose editor" && <Textarea label="Compose" autosize minRows={8} value={compose} onChange={e => setCompose(e.currentTarget.value)} />}
          {!isScript && <Switch label="Pre Build Images" description="Build before deployment and keep the latest five complete image versions." checked={build} onChange={e => setBuild(e.currentTarget.checked)} />}
        </> : isScript && step === 1 ? <ScriptSetup key={`${normalizedRepo}:${branch}:${account}`} source={{repo:normalizedRepo,branch,account}} title={name} initial={script?.config} onPrepared={prepared => { setScript(prepared); setStep(2); }} /> : <>
          {policy?.active && <Text size="sm">Owner Group: {ownerGroups.find(g => g._id?.$oid === selectedGroup)?.name}</Text>}
          <Text fw={500} className={classes.wrap}>{name} · {servers?.find(s => s.id === server)?.name ?? server}</Text>
          <Text size="sm" className={classes.wrap}>{mode}: {mode === "Git repository" ? `${normalizedRepo} · ${branch} · ${isScript && script ? script.compose_path : path}` : mode === "Existing image" ? image : "Compose configured in this deployment"}</Text>
          {isScript && script && <Stack gap="sm"><Text fw={500}>Script Web App · {script.config.title}</Text><ScriptSummary config={script.config} /><Text size="sm">Source: {script.commit.slice(0,12)} · Pre Build Images enabled</Text><Text size="sm">Generated files are saved in the platform. The original repository is unchanged.</Text><details className={classes.details}><summary>Review generated files ({script.files.length})</summary>{script.files.map(f => <details key={f.path}><summary>{f.path}</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{f.contents}</pre></details>)}</details></Stack>}
          {confirmStorage && <StorageAdvice />}
          <Text size="sm" c="dimmed">Create saves your configuration. Choose Deploy when ready, then follow progress in Updates and saved versions in History.</Text>
        </>}
        <Group justify="flex-end">
          {step > 0 && <Button variant="default" onClick={() => setStep(step - 1)}>Back</Button>}
          {!(isScript && step === 1) && <Button loading={isPending} onClick={step === reviewStep ? submit : () => { const problem = validate(); setError(problem); if (!problem) setStep(1); }}>{step === reviewStep ? (confirmStorage ? "Confirm" : "Create Deployment") : isScript ? 'Set up tool' : "Review"}</Button>}
        </Group>
      </Stack>
    </Modal>
  </>;
}
