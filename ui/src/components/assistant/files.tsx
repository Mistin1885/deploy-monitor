import { useId, useState } from 'react';
import { Button, Code, Group, Modal, Select, Stack, Text, TextInput, Alert, Badge } from '@mantine/core';
import { MonacoEditor, languageFromPath } from 'mogh_ui';
import { readScript, ScriptSummary } from '@/resources/stack/script-setup';
import SourceCopyButton from '@/resources/stack/source-copy-button';
import { ai, Draft, SourceFile } from './api';

export function FileReview({ files, before = {} }: { files: SourceFile[]; before?: Record<string, string | null> }) {
  const editorId = useId().replace(/:/g, '');
  const [path, setPath] = useState(files[0]?.path || '');
  const file = files.find(f => f.path === path) || files[0];
  const script = readScript(files);
  if (!file) return null;
  return <Stack gap="sm">
    {script && <ScriptSummary config={script} />}
    <Select label="File" value={file.path} data={files.map(f => f.path)} onChange={v => setPath(v || '')} />
    <Group justify="space-between"><Text size="sm" ff="monospace" style={{ overflowWrap: 'anywhere' }}>{file.path}</Text><SourceCopyButton content={file.contents} label={file.path} /></Group>
    <details><summary>Current source {before[file.path] == null ? '(new file)' : ''}</summary><Code block style={{ whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto' }}>{before[file.path] ?? 'This file does not exist in the inspected source.'}</Code></details>
    <Text size="sm" fw={500}>Proposed contents</Text>
    <MonacoEditor filename={`assistant-${editorId}-${encodeURIComponent(file.path)}`} value={file.contents} language={file.path.includes('Dockerfile') ? 'dockerfile' : languageFromPath(file.path)} readOnly />
  </Stack>;
}

export default function DraftCard({ draft, refresh }: { draft: Draft; refresh: () => void }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<string | null>('platform');
  const [message, setMessage] = useState('[Deploy Monitor] Prepare deployment files');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Stack className="bordered-light" p="sm" bdrs="md" gap="xs">
    <Group justify="space-between"><Text fw={600}>Deployment files</Text><Badge variant="light">Draft</Badge></Group>
    <Text size="sm">{draft.summary}</Text>
    <Text size="sm">{draft.files.map(f => f.path).join(', ')}</Text>
    <Button variant="default" onClick={() => setOpen(true)}>Review files</Button>
    <Modal opened={open} onClose={() => setOpen(false)} title="Review deployment files" size="xl">
      <Stack>
        <Text>{draft.inspection.repo} · {draft.inspection.branch} · {draft.inspection.commit.slice(0, 8)}</Text>
        <FileReview files={draft.files} before={draft.before} />
        <Select label="How should these files be applied?" value={mode} onChange={setMode} data={[
          { value: 'platform', label: 'Keep files in Deploy Monitor' }, { value: 'repo', label: 'Commit files to GitHub using the configured account' }, { value: 'copy', label: 'I will copy the files to my repository' },
        ]} />
        {mode === 'repo' && <><Text size="sm">Requires Contents write permission and an allowed branch. Files will be committed together. Credentials stay on the server.</Text><TextInput label="Commit message" value={message} onChange={e => setMessage(e.currentTarget.value)} maxLength={500} /></>}
        {mode === 'copy' && <Text size="sm">Use the copy button for each file. After committing them, refresh the source in your deployment and ask the assistant to verify the paths.</Text>}
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="end"><Button variant="default" onClick={() => setOpen(false)}>Close</Button>{mode !== 'copy' && <Button loading={busy} onClick={async () => {
          setBusy(true); setError('');
          try { await ai(`drafts/${draft.id}/plan`, { mode, commit_message: message }); refresh(); setOpen(false); }
          catch (e) { setError((e as Error).message); } finally { setBusy(false); }
        }}>Prepare confirmation</Button>}</Group>
      </Stack>
    </Modal>
  </Stack>;
}
