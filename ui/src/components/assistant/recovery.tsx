import { useState } from 'react';
import { Alert, Anchor, Button, Group, Paper, Stack, Text, Textarea } from '@mantine/core';
import SourceCopyButton from '@/resources/stack/source-copy-button';
import { ai } from './api';

export type Recovery = { version?: number; errors: string[]; checks: string[]; location: string; stack: string; prompt: string; source: { repo?: string; branch?: string; commit?: string }; feature_selection_saved: boolean };
export default function RecoveryCard({ recovery: r, busy, session, message, refresh }: { recovery: Recovery; busy: boolean; session: string; message: string; refresh: () => void }) {
  const [pulling, setPulling] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const retry = async () => {
    setPulling(true); setNotice(''); setError('');
    try {
      const result = await ai<{ status: string; commit: string; message?: string }>('recovery/pull-retry', { session, message });
      setNotice(result.message || `Fetched ${result.commit.slice(0, 12)}. The assistant is checking the updated source.`);
      refresh();
    } catch (e) { setError((e as Error).message); } finally { setPulling(false); }
  };
  return <Paper withBorder p="sm" radius="sm"><Stack gap="sm">
    <Text fw={600}>Waiting for repository changes</Text>
    <Text size="sm">Give the code-fix prompt to the AI that edits your repository. It describes the entry, input/output, dependency and test requirements; it contains no platform operation instructions.</Text>
    <Text fw={500} size="sm">Observed issue</Text>
    {r.errors.map((error, i) => <Text key={i} size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{error}</Text>)}
    <Text fw={500} size="sm">Next steps</Text>
    <Text size="sm">1. Copy the prompt below into your repository’s development AI. Review its code and README changes and run its sample tests.</Text>
    <Text size="sm">2. Commit and push the fixes to {r.source.repo || 'your repository'} on branch {r.source.branch || 'the inspected branch'}.</Text>
    <Text size="sm">3. Return here and choose Pull & retry. This fetches the latest source for inspection; it does not restart or deploy a service.</Text>
    {r.source.commit && <Text size="xs">Previous source: {r.source.commit.slice(0, 12)}</Text>}
    {r.feature_selection_saved && <Text size="sm">Your previous feature choices are retained as context. Changed source or entries are checked again before preparing settings.</Text>}
    <Group><SourceCopyButton content={r.prompt} label="code-fix prompt" text="Copy code-fix prompt" /><Button variant="default" disabled={busy || !r.source.repo || !r.source.branch} loading={pulling} onClick={retry}>Pull & retry</Button></Group>
    {notice && <Text size="sm" role="status">{notice}</Text>}
    {error && <Alert color="red">{error}</Alert>}
    <details><summary>View code-fix prompt</summary><Textarea aria-label="Code-fix prompt" value={r.prompt} readOnly autosize minRows={6} maxRows={14} mt="sm" onFocus={e => e.currentTarget.select()} /></details>
    <details><summary>Platform setting checks (not included in the prompt)</summary><Stack gap="xs" mt="sm"><Text size="sm">If the issue is a connection or setting error, check it here first; do not rewrite working code solely because preparation failed.</Text>{r.checks.map((check, i) => <Text key={i} size="sm">{check}</Text>)}<Text size="sm">{r.location}</Text><Anchor href={r.stack ? `/deployments/${r.stack}` : '/deployments'} size="sm">Open deployment settings</Anchor></Stack></details>
  </Stack></Paper>;
}
