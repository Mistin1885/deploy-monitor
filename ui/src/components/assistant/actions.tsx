import { useState } from 'react';
import { Alert, Anchor, Badge, Button, Checkbox, Code, Group, Stack, Text } from '@mantine/core';
import { ConfirmModal } from 'mogh_ui';
import { Play, Square, RefreshCw, Save } from 'lucide-react';
import { Action, ai } from './api';
import { FileReview } from './files';

export default function ActionCard({ action, refresh, busy }: { action: Action; refresh: () => void; busy: boolean }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [approveMounts, setApproveMounts] = useState(false);
  const [approveSource, setApproveSource] = useState(false);
  const p = action.payload;
  const mounts = p.host_mounts || [];
  const sourceRepair = action.kind === 'source_repair';
  const label = action.kind === 'operation' ? ({ start: 'Start', stop: 'Stop', redeploy: 'Deploy' }[p.operation as string] || 'Deploy') : action.kind === 'files' ? (p.mode === 'repo' ? 'Commit & push' : 'Save files') : action.kind === 'ports' ? 'Save port setting' : action.kind === 'portal' ? 'Save portal settings' : sourceRepair ? 'Commit source repair' : 'Create deployment';
  const Icon = p.operation === 'stop' ? Square : p.operation === 'start' ? Play : p.operation === 'redeploy' ? RefreshCw : Save;
  const files = p.files || p.config?.managed_files || [];
  return <Stack className="bordered-light" p="sm" bdrs="md" gap="xs">
    <Group justify="space-between"><Text fw={600}>{action.summary}</Text><Badge color={action.status === 'failed' ? 'red' : action.status === 'completed' ? 'green' : 'gray'} variant="light">{action.status === 'pending' ? 'Review required' : action.status}</Badge></Group>
    <Text size="sm">Deployment: {action.confirm_text}</Text>
    {(p.server || p.config?.server_id) && <Text size="sm">Server: {p.server || p.config.server_id}</Text>}
    {(p.commit || p.config?.commit) && <Text size="sm">Source: {p.revision || p.branch || p.config?.branch} · {(p.commit || p.config.commit).slice(0, 8)}</Text>}
    {p.mode === 'repo' && <><Text size="sm">Repository: {p.repo} · {p.branch}</Text><Text size="sm">Commit: {p.commit_message}</Text></>}
    {p.reason && <Text size="sm">{p.reason}</Text>}
    {sourceRepair && <Stack gap="xs">
      <Text size="sm">Repository: {p.repo} · {p.branch}. Only the paths below will change. Existing containers and deployment pins stay unchanged. GitHub Contents write access and branch permission are required.</Text>
      {p.changes.map((change: any) => <Stack key={change.path} gap={4} className="bordered-light" p="xs" bdrs="sm">
        <Text size="sm" fw={600} style={{overflowWrap:'anywhere'}}>{change.path}</Text>
        <Text size="sm">{change.reason}</Text>
        <Code style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>Current symlink → {change.target || '(target not inspected)'}</Code>
        <Text size="sm">{change.operation === 'remove' ? 'Remove this symlink from Git. Its target is not deleted. Check whether application code or tests still need this path.' : `Replace the link with the existing text file at ${change.resolved}. Future target edits will no longer update this copy.`}</Text>
        {change.contents !== null && <details><summary>Proposed regular file contents</summary><Code block style={{whiteSpace:'pre-wrap',maxHeight:200,overflow:'auto'}}>{change.contents}</Code></details>}
      </Stack>)}
      <Text size="sm">If this account cannot write, apply these exact changes in your development repository and push them, then ask the assistant to inspect again. A fork alone does not alter these links.</Text>
      {action.status === 'pending' && <Checkbox checked={approveSource} onChange={e => setApproveSource(e.currentTarget.checked)} label="I approve only these listed repository changes" />}
    </Stack>}
    {mounts.length > 0 && <Stack gap={4}>
      <Text size="sm" fw={600}>Host storage access · administrator approval required</Text>
      {mounts.map((mount: any) => <Code key={`${mount.service}:${mount.source}:${mount.target}`} style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{mount.service}: {mount.source} → {mount.target} ({mount.read_only ? 'read only' : 'read / write'})</Code>)}
      <Text size="sm">The application can access existing contents at these host paths after Deploy. Check ownership, permissions and any host symlinks. This review does not create directories, change permissions or replace containers.</Text>
      {action.status === 'pending' && <Checkbox checked={approveMounts} onChange={e => setApproveMounts(e.currentTarget.checked)} label="I approve these exact host directory mappings" />}
    </Stack>}
    {action.kind === 'ports' && <><Text size="sm">{p.service}: host {p.previous} → {p.published} · container {p.target}/{p.protocol} unchanged</Text><Text size="sm">Only the host port setting changes. Review Deploy separately to apply it. Suggested availability is not reserved.</Text></>}
    {p.operation === 'stop' && <Text size="sm">Stops all services in this deployment. Containers and volumes are retained.</Text>}
    {p.operation === 'redeploy' && <Text size="sm">May interrupt service while containers are updated. Further repair changes require a new confirmation.</Text>}
    {action.error && <Alert color="red">{action.error}</Alert>}
    {action.result?.message && action.status !== 'failed' && <Text size="sm">{action.result.message}</Text>}
    {action.result?.verification && <Stack gap={4}>
      <Text size="sm" fw={600}>Application verification · not yet verified</Text>
      {action.result.verification.services.map((service: any) => <Text key={service.service} size="sm">{service.service}: {service.state || 'unknown'} · {service.status || 'No health status reported'}</Text>)}
      {action.result.verification.next_steps.map((step: string) => <Text key={step} size="sm">{step}</Text>)}
    </Stack>}
    {action.status === 'running' && action.result?.last_checked && <Text size="sm">Last checked: {new Date(action.result.last_checked * 1000).toLocaleTimeString()}. {action.result.stages?.filter(Boolean).join(' → ') || 'Waiting for Docker stage logs; build output may appear when the stage finishes.'}</Text>}
    {action.result?.update_id && <Anchor href={`/updates/${action.result.update_id}`}>View execution log</Anchor>}
    {action.result?.stack && <Anchor href={`/deployments/${action.result.stack}`}>Open deployment</Anchor>}
    {action.result?.commit && <Text size="sm">GitHub commit: {action.result.commit.slice(0, 12)}</Text>}
    {error && <Alert color="red">{error}</Alert>}
    {action.status === 'pending' && <ConfirmModal
      confirmText={action.confirm_text} icon={<Icon size={16} />} title={label}
      confirmButtonContent={label} disableModal={false} size={files.length ? 'xl' : 'lg'}
      disabled={busy || action.expires * 1000 < Date.now() || (mounts.length > 0 && !approveMounts) || (sourceRepair && !approveSource)} loading={pending}
      topAdditonal={<Stack gap="sm"><Text>{action.summary}</Text>{action.kind === 'ports' && <Text>Host {p.previous} → {p.published}; container {p.target}/{p.protocol}. No automatic restart.</Text>}<Text size="sm">{p.repo || p.config?.repo} {p.branch || p.config?.branch}</Text>{files.length > 0 && <FileReview files={files} before={p.before} />}{p.commit_message && <Text>Commit message: {p.commit_message}</Text>}</Stack>}
      onConfirm={async () => {
        setPending(true); setError('');
        try { await ai(`actions/${action.id}/confirm`, { confirm_text: action.confirm_text, approve_host_mounts: approveMounts ? mounts : [], approve_source_changes: approveSource }); refresh(); }
        catch (e) { setError((e as Error).message); throw e; }
        finally { setPending(false); }
      }}
    >{label}</ConfirmModal>}
    {action.status === 'pending' && action.expires * 1000 < Date.now() && <><Text size="sm">This review expired. Refresh checks source/settings drift and prepares a new confirmation without calling the model or executing the action.</Text><Button variant="default" disabled={busy} loading={pending} onClick={async () => {setPending(true); setError(''); try {await ai(`actions/${action.id}/refresh`,{}); refresh();} catch(e) {setError((e as Error).message);} finally {setPending(false);}}}>Refresh review</Button></>}
  </Stack>;
}
