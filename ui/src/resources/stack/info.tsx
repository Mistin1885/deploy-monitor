import { useInvalidate, usePermissions, useRead, useWrite } from "@/lib/hooks";
import { useLocalStorage } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { ReactNode, useState } from "react";
import { useFullStack, useStack } from ".";
import { Types } from "komodo_client";
import { Section, ConfirmModal, ShowHideButton, languageFromPath, MonacoEditor } from "mogh_ui";
import { Alert, Badge, Button, Code, Group, Modal, Select, Stack, Switch, Text, Textarea, TextInput } from "@mantine/core";
import { FilePlus, Folder, GitBranch, RefreshCw, Save } from "lucide-react";
import { isDockerfile, normalizeSourcePath, safeSourcePath, sourceFiles, SourceKind } from "./source-files";
import SourceCopyButton from "./source-copy-button";
import { SCRIPT_ROOT } from './script-setup';
import { DEFAULT_PROMPT } from "@/components/assistant/api";
import classes from "./workflow.module.scss";

export default function StackInfo({ id, titleOther }: { id: string; titleOther: ReactNode }) {
  const [edits, setEdits] = useLocalStorage<Record<string, string | undefined>>({ key: `stack-${id}-edits`, defaultValue: {} });
  const [show, setShow] = useState<Record<string, boolean | undefined>>({});
  const [filePath, setFilePath] = useState("Dockerfile");
  const [fileKind, setFileKind] = useState<SourceKind>("dockerfile");
  const [adding, setAdding] = useState(false);
  const [saveFromHere, setSaveFromHere] = useState(false);
  const [draftFiles, setDraftFiles] = useLocalStorage<{ path: string; kind: SourceKind }[]>({ key: `stack-${id}-source-drafts`, defaultValue: [] });
  const [pending, setPending] = useState<{ path: string; contents: string } | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [error, setError] = useState("");
  const invalidate = useInvalidate();
  const { canWrite, canExecute } = usePermissions({ type: "Stack", id });
  const stack = useFullStack(id);
  const globalDisabled = useRead("GetCoreInfo", {}).data?.ui_write_disabled ?? false;
  const filesOnHost = stack?.config?.files_on_host ?? false;
  const gitRepo = !filesOnHost && !!(stack?.config?.repo || stack?.config?.linked_repo);
  const managedFiles = stack?.config?.managed_files ?? [];
  const isManaged = (path: string) => managedFiles.some(f => f.path === path);
  const pendingManaged = !!pending && isManaged(pending.path);
  const canSave = canWrite && !globalDisabled && (filesOnHost || gitRepo);
  const linked = useRead("GetRepo", { repo: stack?.config?.linked_repo ?? "" }, { enabled: !!stack?.config?.linked_repo }).data;
  const runDirectory = stack?.config?.run_directory || ".";
  const repo = linked?.config?.repo || stack?.config?.repo;
  const branch = linked?.config?.branch || stack?.config?.branch || "main";
  const destination = (path: string) => `${runDirectory.replace(/\/$/, "")}/${path}`;
  const latestContents = stack?.info?.remote_contents ?? (!gitRepo && !filesOnHost && stack?.config?.file_contents ? [{ path: "compose.yaml", contents: stack.config.file_contents }] : []);
  const latestErrors = stack?.info?.remote_errors ?? [];
  const notDown = useStack(id)?.info.state !== Types.StackState.Down;
  const { mutateAsync: write, isPending } = useWrite("WriteStackFileContents", { onError: () => {} });
  const { mutateAsync: update, isPending: tracking } = useWrite("UpdateStack", { onError: () => {} });
  const { mutateAsync: refresh, isPending: refreshing } = useWrite("RefreshStackCache", { onError: () => {} });

  const composePaths = stack?.config?.file_paths?.length ? stack.config.file_paths : ["compose.yaml"];
  const files = sourceFiles({ composePaths, configPaths: (stack?.config?.config_files ?? []).map(f => f.path), contents: latestContents, errors: latestErrors, missing: stack?.info?.missing_files ?? [], drafts: draftFiles });
  const canLoad = canWrite && canExecute && !globalDisabled && (gitRepo || filesOnHost);
  const busy = isPending || tracking || refreshing;
  const ensureTracked = async (path: string, kind: SourceKind) => {
    if (!stack?.config) return;
    if (composePaths.some(p => normalizeSourcePath(p) === path) || stack.config.config_files?.some(f => normalizeSourcePath(f.path) === path)) return;
    await update({ id, config: kind === "compose"
      ? { file_paths: [...composePaths, path] }
      : { config_files: [...(stack.config.config_files ?? []), { path }] } });
  };
  const review = (path: string, contents: string) => {
    setError(""); setPending({ path, contents });
    setCommitMessage(`[Deploy Monitor] Update ${destination(path)}`);
  };
  const save = async () => {
    if (!pending || !canSave || !saveFromHere) return;
    setError("");
    let written = false;
    try {
      if (isManaged(pending.path)) {
        await update({ id, config: { managed_files: managedFiles.map(f => f.path === pending.path ? { ...f, contents: pending.contents } : f) } });
        setEdits(previous => ({ ...previous, [pending.path]: undefined }));
        setPending(null); invalidate(["GetStack"]);
        notifications.show({ message: "Platform file saved. Deploy separately when ready.", color: "green" });
        return;
      }
      const result = await write({ stack: id, file_path: pending.path, contents: pending.contents, ...(gitRepo ? { commit_message: commitMessage } : {}) });
      if (!result.success) { setError("The file was not saved or pushed. Your draft is safe: copy it and add it to the repository yourself, or check Updates. A read-only token is valid for deployment; direct pushes also depend on branch rules."); return; }
      written = true;
      await ensureTracked(pending.path, files.find(f => f.path === pending.path)?.kind ?? "custom");
      if (canExecute) await refresh({ stack: id });
      setEdits(previous => ({ ...previous, [pending.path]: undefined }));
      setDraftFiles(previous => previous.filter(f => f.path !== pending.path));
      setPending(null); invalidate(["GetStack"]);
      notifications.show({ message: gitRepo ? "File committed and pushed" : "File saved on server", color: "green" });
    } catch {
      setError(written ? "The file was saved, but tracking or refresh did not finish. Check Config and refresh before saving again. Your draft is retained." : "Could not save this file. Your draft is retained and can be copied. Check the source connection, file path and Updates.");
    }
  };
  const load = async (path?: string, kind?: SourceKind) => {
    setError("");
    try {
      if (path && kind) await ensureTracked(path, kind);
      await refresh({ stack: id }); invalidate(["GetStack"]);
    } catch { setError("Could not refresh source files. Check repository read access and the run directory. Existing drafts are retained."); }
  };
  const addDraft = () => {
    const path = normalizeSourcePath(filePath);
    if (!safeSourcePath(path)) return;
    if (!files.some(f => f.path === path)) setDraftFiles(previous => [...previous, { path, kind: fileKind }]);
    setShow(previous => ({ ...previous, [path]: true }));
    setAdding(false);
  };

  return <Section titleOther={titleOther}>
    <Stack gap="lg" className={classes.root}>
      <Stack className="bordered-light" p="md" bdrs="md" gap="md">
        <Group gap="xs"><Folder size={18} /><Text fw={500}>Source files</Text>{!!stack?.config?.managed_files?.length && <Badge variant="light">Platform managed</Badge>}</Group>
        {!!stack?.config?.managed_files?.length && <Text size="sm">Platform-managed deployment files are applied to an isolated source copy during builds. You can edit these files here without AI access. Copy or commit them to GitHub before switching back to repository files.</Text>}
        {!!managedFiles.length && canWrite && !globalDisabled && <Group><ConfirmModal title="Use repository files" confirmText={stack?.name || ""} disableModal={false} disabled={busy}
          topAdditonal={<Stack><Text>Stop applying the {managedFiles.length} platform-managed files: {managedFiles.map(f => f.path).join(", ")}. First commit these files to the repository and select the intended source commit in Config.</Text><Text>No repository files or running containers are changed. Missing source files will block the next deployment.</Text></Stack>}
          onConfirm={async () => { await update({ id, config: { managed_files: [] } }); invalidate(["GetStack"]); }}
        >Use repository files</ConfirmModal></Group>}
        <div className={classes.metadata}>
          {gitRepo && <Stack gap={4} className={classes.wrap}><Text size="xs" c="dimmed">Repository</Text><Text size="sm">{repo}</Text></Stack>}
          {gitRepo && <Stack gap={4} className={classes.wrap}><Text size="xs" c="dimmed">Branch</Text><Group gap={6} wrap="nowrap"><GitBranch size={14} style={{ flexShrink: 0 }} /><Text size="sm" className={classes.wrap}>{branch}</Text></Group></Stack>}
          <Stack gap={4} className={classes.wrap}><Text size="xs" c="dimmed">Run directory</Text><Code px={6} py={2} w="fit-content" className={classes.wrap}>{runDirectory}</Code><Text size="xs" c="dimmed">{gitRepo ? "Relative to the repository root" : "Relative to the deployment workspace"}</Text></Stack>
        </div>
        <Group justify="space-between" align="center" gap="sm">
          <Text size="sm" c="dimmed">Edit a local draft, then copy it to your source. A read-only Git token is enough to read and deploy.</Text>
          <Group gap="xs"><SourceCopyButton label="deployment instructions for your AI" content={`${DEFAULT_PROMPT}\n\nCurrent deployment: ${stack?.name}\nRepository: ${repo || "not configured"}\nBranch: ${branch}\nRun directory: ${runDirectory}\nCompose paths: ${composePaths.join(", ")}`} /><Button variant="default" leftSection={<FilePlus size={16} />} onClick={() => setAdding(true)}>Add file</Button>
            {canExecute && !globalDisabled && (gitRepo || filesOnHost) && <Button variant="outline" leftSection={<RefreshCw size={16} />} loading={refreshing} disabled={busy} onClick={() => load()}>Refresh files</Button>}
          </Group>
        </Group>
        {canSave && <Switch label={managedFiles.length ? "Enable file saving (platform files stay in Deploy Monitor)" : gitRepo ? "Save files from here (requires repository write access)" : "Save files to the server from here"} checked={saveFromHere} onChange={e => setSaveFromHere(e.currentTarget.checked)} />}
        {saveFromHere && gitRepo && <Text size="xs" c="dimmed">Token write access has not been checked. Direct saves need Contents: Read and write and an allowed branch. You can keep using Copy contents with read-only access.</Text>}
      </Stack>
      {error && !pending && <Alert color="orange">{error}</Alert>}
      {latestErrors.filter(file => !safeSourcePath(file.path)).map(file => <Alert key={file.path} color="orange" title="Source unavailable"><Text size="sm">Could not read the source. Check repository access and connection settings; this does not mean files are missing.</Text><details className={classes.details}><summary>Details</summary><Code block style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{file.contents}</Code></details></Alert>)}
      {files.map(file => {
        const visible = show[file.path] ?? (files.length < 3 || file.state === "missing" || file.state === "draft");
        const value = edits[file.path] ?? file.contents;
        const dirty = edits[file.path] !== undefined && edits[file.path] !== file.contents;
        const available = file.state === "loaded" || file.state === "missing";
        return <Stack key={file.path} className="bordered-light" p="md" bdrs="md" gap="sm">
          <Group justify="space-between" align="start" gap="sm">
            <Group gap="xs" className={classes.wrap}><Text ff="monospace" className={classes.wrap}>{file.path}</Text><Badge variant="light" color={file.state === "missing" ? "orange" : "gray"}>{(isManaged(file.path) ? "Platform file" : ({ loaded: "Source file", missing: "Missing file", unavailable: "Read unavailable", draft: "Local draft", unchecked: "Not loaded" })[file.state])}</Badge></Group>
            <Group gap="xs">
              <SourceCopyButton label={`contents of ${file.path}`} content={value} />
              {file.state === "draft" && <Button variant="subtle" color="gray" onClick={() => { setDraftFiles(previous => previous.filter(f => f.path !== file.path)); setEdits(previous => ({ ...previous, [file.path]: undefined })); }}>Remove draft</Button>}
              <Button variant="outline" disabled={!dirty || busy} onClick={() => setEdits(previous => ({ ...previous, [file.path]: undefined }))}>Reset</Button>
              {canSave && saveFromHere && !file.path.startsWith(SCRIPT_ROOT) && <Button disabled={busy || !available || (!dirty && file.state === "loaded")} leftSection={<Save size={16} />} onClick={() => review(file.path, value)}>Review & Save</Button>}
              <ShowHideButton show={visible} setShow={() => setShow(previous => ({ ...previous, [file.path]: !visible }))} />
            </Group>
          </Group>
          <Text size="xs" c="dimmed" className={classes.wrap}>Destination: <Code px={6} py={2} className={classes.wrap}>{destination(file.path)}</Code></Text>
          {file.path.startsWith(SCRIPT_ROOT) && <Text size="sm">Generated by tool setup. Edit this tool in Config → Edit tool setup to regenerate all related files together.</Text>}
          {file.state === "missing" && <Text size="sm">This file was not found in the source. Edit the example below, copy its contents and add it at the destination above{gitRepo ? ` on ${branch}` : " on the server"}. Then refresh files. {gitRepo ? "Deploy Monitor can keep using a read-only token; a repository maintainer can add the file." : "No Git token is needed for files on the server."}</Text>}
          {file.state === "draft" && <Text size="sm" c="dimmed">This is a local draft; the source has not been checked. Copy the content to the destination above, or load the existing file first. Drafts do not change deployment settings.</Text>}
          {(file.state === "draft" || file.state === "unchecked") && canLoad && <Group><Button variant="default" loading={tracking || refreshing} disabled={busy} onClick={() => load(file.path, file.kind)}>Load from source</Button><Text size="xs" c="dimmed">Load before saving from here. This tracks the path; a missing tracked file blocks deployment until added.</Text></Group>}
          {file.state === "unavailable" && <Stack gap="xs"><Text size="sm">The file could not be read. Check access and the path before replacing it. Your draft can still be edited and copied.</Text><details className={classes.details}><summary>Read details</summary><Code block style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{file.detail}</Code></details></Stack>}
          {(file.state === "missing" || file.state === "draft") && file.kind !== "custom" && <Text size="xs" c="dimmed">Static website example: needs index.html and matching Compose / Dockerfile paths. Adapt it to your application and choose a free host port.</Text>}
          {visible && <MonacoEditor value={value} readOnly={file.path.startsWith(SCRIPT_ROOT)} language={file.kind === "dockerfile" ? "dockerfile" : file.kind === "compose" ? "yaml" : languageFromPath(file.path)} filename={`stack-${id}-source-${encodeURIComponent(file.path)}`} onValueChange={contents => setEdits(previous => ({ ...previous, [file.path]: contents }))} />}
        </Stack>;
      })}
      <Modal opened={adding} onClose={() => setAdding(false)} title="Add source file" size="md">
        <Stack>
          <Select label="File type" value={fileKind} data={[{ value: "compose", label: "Compose" }, { value: "dockerfile", label: "Dockerfile" }, { value: "custom", label: "Custom file" }]} onChange={v => { const kind = v as SourceKind; setFileKind(kind); setFilePath(kind === "compose" ? "compose.yaml" : kind === "dockerfile" ? "Dockerfile" : ""); }} allowDeselect={false} />
          <TextInput label="File path" value={filePath} onChange={e => setFilePath(e.currentTarget.value)} placeholder="Path relative to the run directory" error={!safeSourcePath(filePath) ? "Use a relative path without .. or .git." : undefined} />
          <Text size="sm" className={classes.wrap}>Destination: <Code px={6} py={2}>{destination(filePath)}</Code></Text>
          <Text size="sm" c="dimmed">Adds an editable draft to this browser. Nothing is written to the repository or deployment settings. To save from here, load the source first to avoid replacing an existing file without reviewing it.</Text>
          <Group justify="end"><Button variant="default" onClick={() => setAdding(false)}>Cancel</Button><Button disabled={!safeSourcePath(filePath)} onClick={addDraft}>{files.some(f => f.path === normalizeSourcePath(filePath)) ? "Show file" : "Add draft"}</Button></Group>
        </Stack>
      </Modal>
      {stack?.info?.deployed_config && notDown && <Stack className="bordered-light" p="md" bdrs="md"><Text fw={600}>Deployed config</Text><Text size="sm" c="dimmed">Compose settings used in the last deployment.</Text><MonacoEditor value={stack.info.deployed_config} language="yaml" readOnly /></Stack>}
      <Modal opened={!!pending} onClose={() => !busy && setPending(null)} title={pendingManaged ? "Review platform file" : gitRepo ? "Review changes" : "Review server file"} size="xl" closeOnClickOutside={!busy} closeOnEscape={!busy}>
        {pending && <Stack>
          <Stack gap="xs" className="bordered-light" p="md" bdrs="md">
            <Text size="sm" className={classes.wrap}>File: <Code px={6} py={2} className={classes.wrap}>{destination(pending.path)}</Code></Text>
            {pendingManaged && <Text size="sm">Save to Deploy Monitor only. No repository write or deployment will run.</Text>}
            {gitRepo && !pendingManaged && <Text size="sm" className={classes.wrap}>Push to <b>{repo}</b> on <b>{branch}</b>.</Text>}
            <Text size="sm" c="dimmed">{!pendingManaged && stack?.config?.auto_update ? "Auto Update is enabled. This change may trigger a deployment." : "Saving a file does not deploy it. Deploy when you are ready."}</Text>
          </Stack>
          {gitRepo && !pendingManaged && <Textarea label="Commit message" value={commitMessage} onChange={e => setCommitMessage(e.currentTarget.value)} minRows={2} autosize maxLength={2000} disabled={isPending} error={new TextEncoder().encode(commitMessage).length > 2000 ? "Keep the commit message under 2,000 bytes." : undefined} required />}
          {/* mogh_ui uses the basename as the model URI. Keep unique identities without slashes,
              so closing this editor cannot dispose the underlying source editor's model. */}
          <MonacoEditor value={pending.contents} language={isDockerfile(pending.path) ? "dockerfile" : languageFromPath(pending.path)} filename={`stack-${id}-review-${encodeURIComponent(pending.path)}`} readOnly={isPending} onValueChange={contents => { setPending(previous => previous && ({ ...previous, contents })); setEdits(previous => ({ ...previous, [pending.path]: contents })); }} />
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="end"><SourceCopyButton label={`contents of ${pending.path}`} content={pending.contents} /><Button variant="default" disabled={isPending} onClick={() => setPending(null)}>Cancel</Button><Button onClick={save} loading={isPending || tracking} disabled={!canSave || (gitRepo && !pendingManaged && (!commitMessage.trim() || new TextEncoder().encode(commitMessage).length > 2000 || commitMessage.includes("\0")))}>{pendingManaged ? "Save platform file" : gitRepo ? "Commit & push" : "Save file"}</Button></Group>
        </Stack>}
      </Modal>
    </Stack>
  </Section>;
}
