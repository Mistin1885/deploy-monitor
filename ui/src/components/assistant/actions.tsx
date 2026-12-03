import { useState } from 'react';
import { Alert, Anchor, Badge, Group, Stack, Text } from '@mantine/core';
import { ConfirmModal } from 'mogh_ui';
import { Play, Square, RefreshCw, Save } from 'lucide-react';
import { Action, ai } from './api';
import { FileReview } from './files';

export default function ActionCard({ action, refresh, busy }: { action: Action; refresh: () => void; busy: boolean }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const p = action.payload;
  const label = action.kind === 'operation' ? ({ start: 'Start', stop: 'Stop', redeploy: 'Deploy' }[p.operation as string] || 'Deploy') : action.kind === 'files' ? (p.mode === 'repo' ? 'Commit & push' : 'Save files') : action.kind === 'ports' ? 'Save port setting' : 'Create deployment';
  const Icon = p.operation === 'stop' ? Square : p.operation === 'start' ? Play : p.operation === 'redeploy' ? RefreshCw : Save;
  const files = p.files || p.config?.managed_files || [];
  return <Stack className="bordered-light" p="sm" bdrs="md" gap="xs">
    <Group justify="space-between"><Text fw={600}>{action.summary}</Text><Badge color={action.status === 'failed' ? 'red' : action.status === 'completed' ? 'green' : 'gray'} variant="light">{action.status === 'pending' ? 'Review required' : action.status}</Badge></Group>
    <Text size="sm">Deployment: {action.confirm_text}</Text>
    {(p.server || p.config?.server_id) && <Text size="sm">Server: {p.server || p.config.server_id}</Text>}
    {(p.commit || p.config?.commit) && <Text size="sm">Source: {p.revision || p.branch || p.config?.branch} · {(p.commit || p.config.commit).slice(0, 8)}</Text>}
    {p.mode === 'repo' && <><Text size="sm">Repository: {p.repo} · {p.branch}</Text><Text size="sm">Commit: {p.commit_message}</Text></>}
    {p.reason && <Text size="sm">{p.reason}</Text>}
    {action.kind === 'ports' && <><Text size="sm">{p.service}: host {p.previous} → {p.published} · container {p.target}/{p.protocol} unchanged</Text><Text size="sm">Only the host port setting changes. Review Deploy separately to apply it. Suggested availability is not reserved.</Text></>}
    {p.operation === 'stop' && <Text size="sm">Stops all services in this deployment. Containers and volumes are retained.</Text>}
    {p.operation === 'redeploy' && <Text size="sm">May interrupt service while containers are updated. Further repair changes require a new confirmation.</Text>}
    {action.error && <Alert color="red">{action.error}</Alert>}
    {action.result?.message && action.status !== 'failed' && <Text size="sm">{action.result.message}</Text>}
    {action.result?.update_id && <Anchor href={`/updates/${action.result.update_id}`}>View execution log</Anchor>}
    {action.result?.stack && <Anchor href={`/deployments/${action.result.stack}`}>Open deployment</Anchor>}
    {action.result?.commit && <Text size="sm">GitHub commit: {action.result.commit.slice(0, 12)}</Text>}
    {error && <Alert color="red">{error}</Alert>}
    {action.status === 'pending' && <ConfirmModal
      confirmText={action.confirm_text} icon={<Icon size={16} />} title={label}
      confirmButtonContent={label} disableModal={false} size={files.length ? 'xl' : 'lg'}
      disabled={busy || action.expires * 1000 < Date.now()} loading={pending}
      topAdditonal={<Stack gap="sm"><Text>{action.summary}</Text>{action.kind === 'ports' && <Text>Host {p.previous} → {p.published}; container {p.target}/{p.protocol}. No automatic restart.</Text>}<Text size="sm">{p.repo || p.config?.repo} {p.branch || p.config?.branch}</Text>{files.length > 0 && <FileReview files={files} before={p.before} />}{p.commit_message && <Text>Commit message: {p.commit_message}</Text>}</Stack>}
      onConfirm={async () => {
        setPending(true); setError('');
        try { await ai(`actions/${action.id}/confirm`, { confirm_text: action.confirm_text }); refresh(); }
        catch (e) { setError((e as Error).message); throw e; }
        finally { setPending(false); }
      }}
    >{label}</ConfirmModal>}
    {action.status === 'pending' && action.expires * 1000 < Date.now() && <Text size="sm">This review expired. Ask the assistant to prepare a fresh action.</Text>}
  </Stack>;
}
