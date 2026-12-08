import { useEffect, useState } from 'react';
import { Accordion, Alert, Badge, Button, Group, NumberInput, PasswordInput, SegmentedControl, Select, SimpleGrid, Stack, Switch, Table, Text, TextInput } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { notifications } from '@mantine/notifications';
import { ai, count, cost } from '@/components/assistant/api';
import AssistantUsage from '@/components/assistant/usage';

type Config = { enabled: boolean; provider: string; model: string; has_key: boolean; api_key?: string; default_limit: number; task_limit: number; context_limit: number; max_output: number; max_calls: number; debug_attempts: number; auto_debug: boolean; input_rate: number | null; output_rate: number | null; cached_rate: number | null; cache_write_rate: number | null };
type Policy = { id: string; username: string; enabled: boolean; limit: number; threshold: number; limit_source: 'user' | 'default'; default_limit: number };
type UsageRow = { owner: string; username: string; tokens: number; reserved: number; calls: number; tasks: number; cost: number | null; unpriced_calls: number; unknown_calls: number };
type TaskUsage = { owner: string; username: string; task: string; provider: string; model: string; kind: string; status: string; tokens: number; reserved: number; calls: number };
type Report = { users: UsageRow[]; total: UsageRow; policies: Policy[]; task_usage: TaskUsage[] };

function UserPolicy({ policy, usage, onSaved }: { policy: Policy; usage?: UsageRow; onSaved: () => void }) {
  const [limit, setLimit] = useState<number | string>(policy.limit);
  const [enabled, setEnabled] = useState(policy.enabled);
  const [useDefault, setUseDefault] = useState(policy.limit_source === 'default');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setLimit(policy.limit); setEnabled(policy.enabled); setUseDefault(policy.limit_source === 'default'); }, [policy.limit, policy.enabled, policy.limit_source]);
  return <Table.Tr>
    <Table.Td><Text size="sm">{policy.username}</Text></Table.Td>
    <Table.Td><Switch aria-label={`AI access for ${policy.username}`} checked={enabled} onChange={e => setEnabled(e.currentTarget.checked)} /></Table.Td>
    <Table.Td><Stack gap="xs"><Switch label="Use default monthly tokens" checked={useDefault} onChange={e => setUseDefault(e.currentTarget.checked)} />
      <NumberInput aria-label={`Monthly token limit for ${policy.username}`} value={useDefault ? policy.default_limit : limit} disabled={useDefault} onChange={setLimit} min={0} max={1000000000} allowDecimal={false} thousandSeparator w={160} />
      <Text size="xs">{useDefault ? 'Follows saved Default monthly tokens' : 'Custom user limit overrides the default'}</Text></Stack></Table.Td>
    <Table.Td>{count(usage?.tokens || 0)}</Table.Td><Table.Td>{count(usage?.reserved || 0)}</Table.Td>
    <Table.Td>{count(usage?.calls || 0)}</Table.Td><Table.Td>{count(usage?.tasks || 0)}</Table.Td>
    <Table.Td>{usage ? cost(usage.cost) : '$0.0000'}{!!usage?.unpriced_calls && <Text size="xs">{usage.unpriced_calls} unpriced requests</Text>}</Table.Td>
    <Table.Td><Button size="xs" variant="default" loading={busy} disabled={useDefault === (policy.limit_source === 'default') && (useDefault || Number(limit) === policy.limit) && enabled === policy.enabled} onClick={async () => {
      setBusy(true);
      try { await ai(`admin/users/${policy.id}`, { limit: Number(limit), enabled, use_default: useDefault }); onSaved(); }
      catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally { setBusy(false); }
    }}>Save</Button></Table.Td>
  </Table.Tr>;
}

export default function SettingsAssistant() {
  const query = useQuery({ queryKey: ['ai-admin-config'], queryFn: () => ai<Config>('admin/config') });
  const [cfg, setCfg] = useState<Config | null>(null);
  const [period, setPeriod] = useState('month');
  const [view, setView] = useState('total');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [test, setTest] = useState('');
  const qc = useQueryClient();
  const report = useQuery({ queryKey: ['ai-admin-usage', period], queryFn: () => ai<Report>(period === 'all' ? 'admin/usage/all' : 'admin/usage'), refetchInterval: 15000 });
  useEffect(() => { if (query.data) setCfg({ ...query.data, api_key: '' }); }, [query.data]);
  const set = (key: keyof Config, value: unknown) => { setCfg(c => c && { ...c, [key]: value }); setTest(''); };
  const refresh = () => { qc.invalidateQueries({ queryKey: ['ai-admin-usage'] }); qc.invalidateQueries({ queryKey: ['ai-status'] }); };
  if (!cfg) return <Alert color="orange">{query.error?.message || 'Loading assistant settings…'}</Alert>;
  return <Stack gap="xl">
    <Stack className="bordered-light" p="lg" bdrs="md">
      <Group justify="space-between"><Text fw={600}>Model connection</Text><Switch label="Enable AI Assistant" checked={cfg.enabled} onChange={e => set('enabled', e.currentTarget.checked)} /></Group>
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Select label="Provider" value={cfg.provider} onChange={v => set('provider', v)} data={[{ value: 'openai', label: 'OpenAI' }, { value: 'claude', label: 'Anthropic / Claude' }, { value: 'gemini', label: 'Google / Gemini' }]} />
        <TextInput inputWrapperOrder={['label', 'input', 'description', 'error']} label="Model ID" value={cfg.model} onChange={e => set('model', e.currentTarget.value)} description="Use a model available to this API key that supports tool calling." />
      </SimpleGrid>
      <PasswordInput label="API key" value={cfg.api_key || ''} onChange={e => set('api_key', e.currentTarget.value)} placeholder={cfg.has_key ? 'Key saved — leave blank to keep it' : 'Enter API key'} autoComplete="new-password" description="Encrypted on the server. Not sent to browsers after saving or included in conversations." />
      <Group><Button variant="default" loading={busy === 'test'} disabled={!!busy} onClick={async () => {
        setBusy('test'); setError(''); setTest('');
        try { const result = await ai<{ message: string }>('admin/test', cfg); setTest(result.message); refresh(); }
        catch (e) { setError((e as Error).message); } finally { setBusy(''); }
      }}>Test connection & tools</Button>{test && <Badge color="green" variant="light">Tool round-trip passed</Badge>}</Group>
      {test && <Text size="sm">{test}</Text>}
      <Text size="sm">Testing makes real model requests and records usage under your admin account. New connection settings must pass before they can be enabled.</Text>
    </Stack>
    <Stack className="bordered-light" p="lg" bdrs="md">
      <Text fw={600}>Usage limits & auto-debug</Text>
      <SimpleGrid cols={{ base: 1, sm: 2, xl: 3 }}>
        {([['default_limit', 'Default monthly tokens', 0, 1000000000], ['task_limit', 'Tokens per task', 1000, 1000000], ['context_limit', 'Context budget per call', 32000, 1000000], ['max_output', 'Maximum output per call', 256, 16384], ['max_calls', 'Model calls per task', 1, 30], ['debug_attempts', 'Automatic repair attempts', 0, 3]] as const).map(([key, label, min, max]) => <NumberInput key={key} label={label} value={cfg[key]} onChange={v => set(key, Number(v))} min={min} max={max} allowDecimal={false} thousandSeparator />)}
      </SimpleGrid>
      <Text size="sm">A task is one message and its model/tool rounds. Auto-debug starts a separate task; a full deployment may span several tasks. Token limits include the next call's conservative reservation. New-install defaults: 200,000 tokens and 24 model calls per task.</Text>
      <Text size="sm">Context budget per call limits one request, including input, tools and output allowance. It uses a conservative UTF-8 byte-based token estimate, not the provider's exact token count. Keep it within your model's capacity. Tokens per task limits cumulative usage across calls; increasing it does not change the context budget. Saved limits apply before the next model call, including in existing conversations. Requests already sent are not cancelled.</Text>
      <Text size="sm">Default monthly tokens applies to users who inherit the default. By user shows custom overrides and lets you restore inheritance. Changing a limit does not reset usage or outstanding reservations.</Text>
      <Switch label="Automatically investigate failed operations and prepare repair drafts" checked={cfg.auto_debug} onChange={e => set('auto_debug', e.currentTarget.checked)} />
      <Text size="sm">Live changes still use the platform confirmation dialog. A zero monthly limit blocks AI calls; manual deployment remains available.</Text>
    </Stack>
    <Stack className="bordered-light" p="lg" bdrs="md">
      <Text fw={600}>Model pricing · USD per million tokens</Text>
      <Text size="sm">Enter your provider's rates to estimate costs. Leave unknown rates blank; unpriced usage is shown explicitly. Saved rates apply to future requests only.</Text>
      <SimpleGrid cols={{ base: 1, sm: 2, xl: 4 }}>{([['input_rate', 'Uncached input'], ['output_rate', 'Output / reasoning'], ['cached_rate', 'Cache read'], ['cache_write_rate', 'Cache write']] as const).map(([key, label]) => <NumberInput key={key} label={label} min={0} max={10000} decimalScale={6} value={cfg[key] ?? ''} onChange={v => set(key, v === '' ? null : Number(v))} />)}</SimpleGrid>
    </Stack>
    {error && <Alert color="red">{error}</Alert>}
    <Group justify="end"><Button loading={busy === 'save'} disabled={!!busy} onClick={async () => {
      setBusy('save'); setError('');
      try { await ai('admin/config', cfg); await query.refetch(); refresh(); notifications.show({ message: 'AI assistant settings saved', color: 'green' }); }
      catch (e) { setError((e as Error).message); } finally { setBusy(''); }
    }}>Save assistant settings</Button></Group>
    <Stack className="bordered-light" p="lg" bdrs="md">
      <Group justify="space-between"><Text fw={600}>Usage overview</Text><Group><SegmentedControl value={period} onChange={setPeriod} data={[{ value: 'month', label: 'This month' }, { value: 'all', label: 'All time' }]} /><SegmentedControl value={view} onChange={setView} data={[{ value: 'total', label: 'Total' }, { value: 'users', label: 'By user' }]} /></Group></Group>
      {report.error && <Alert color="red">{report.error.message}</Alert>}
      {report.data && <>
        {view === 'total' ? <SimpleGrid cols={{ base: 2, md: 4 }}>{[['Tokens used', count(report.data.total.tokens)], ['Model requests', count(report.data.total.calls)], ['Tasks', count(report.data.total.tasks)], ['Estimated cost · USD', cost(report.data.total.cost)]].map(([label, value]) => <Stack key={label} gap={4}><Text size="sm">{label}</Text><Text size="xl" fw={600}>{value}</Text></Stack>)}</SimpleGrid> : <Table.ScrollContainer minWidth={950}><Table><Table.Thead><Table.Tr>{['User', 'AI access', 'Monthly limit', 'Tokens used', 'Reserved', 'Requests', 'Tasks', 'Est. cost · USD', ''].map((label, i) => <Table.Th key={i}>{label}</Table.Th>)}</Table.Tr></Table.Thead><Table.Tbody>{report.data.policies.map(p => <UserPolicy key={p.id} policy={p} usage={report.data.users.find(u => u.owner === p.id)} onSaved={refresh} />)}</Table.Tbody></Table></Table.ScrollContainer>}
        <Text size="sm">Requests count every model invocation, including tool rounds, connection tests and debugging. Tasks group related invocations. Monthly limits reset in Asia/Taipei.</Text>
        <Accordion variant="contained"><Accordion.Item value="tasks"><Accordion.Control>Recent task usage</Accordion.Control><Accordion.Panel>
          <Text size="sm" mb="sm">Latest 30 task/model groups in the selected period. Completed means the assistant turn ended, not that the deployment succeeded. Needs input may mean a review is ready or a budget was reached. Connection tests are listed separately.</Text>
          <Table.ScrollContainer minWidth={760}><Table><Table.Thead><Table.Tr>{['User / task', 'Kind / status', 'Model', 'Calls', 'Tokens', 'Reserved', 'Tokens / call'].map(label => <Table.Th key={label}>{label}</Table.Th>)}</Table.Tr></Table.Thead><Table.Tbody>
            {report.data.task_usage?.map(t => <Table.Tr key={`${t.owner}:${t.task}:${t.provider}:${t.model}`}><Table.Td>{t.username}<Text size="xs">{t.task.slice(0, 12)}</Text></Table.Td><Table.Td>{t.kind}<Text size="xs">{t.status}</Text></Table.Td><Table.Td>{t.model}</Table.Td><Table.Td>{count(t.calls)}</Table.Td><Table.Td>{count(t.tokens)}</Table.Td><Table.Td>{count(t.reserved)}</Table.Td><Table.Td>{count(Math.round(t.tokens / t.calls))}</Table.Td></Table.Tr>)}
          </Table.Tbody></Table></Table.ScrollContainer>
        </Accordion.Panel></Accordion.Item></Accordion>
        {!!report.data.total.unpriced_calls && <Text size="sm">{count(report.data.total.unpriced_calls)} requests have no complete price estimate; the total only includes priced usage.</Text>}
        {!!report.data.total.unknown_calls && <Alert color="orange">{count(report.data.total.unknown_calls)} requests have unknown provider usage. Their token reservations are retained rather than treated as free requests.</Alert>}
      </>}
    </Stack>
    <Stack className="bordered-light" p="lg" bdrs="md"><AssistantUsage /></Stack>
  </Stack>;
}
