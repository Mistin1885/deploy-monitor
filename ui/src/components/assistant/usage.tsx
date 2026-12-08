import { Alert, Button, Group, NumberInput, Progress, Stack, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { notifications } from '@mantine/notifications';
import { ai, count, useAIStatus } from './api';

export default function AssistantUsage() {
  const status = useAIStatus();
  const usage = status.data?.usage;
  const [threshold, setThreshold] = useState<number | string>(25);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const qc = useQueryClient();
  useEffect(() => { if (usage) setThreshold(usage.threshold); }, [usage?.threshold]);
  if (!usage) return <Text>{status.error?.message || 'Loading usage…'}</Text>;
  return <Stack gap="md">
    <Group justify="space-between"><Text fw={600}>Your AI usage</Text><Text size="sm">{usage.period} · {usage.timezone}</Text></Group>
    <Text>{count(usage.used)} / {count(usage.limit)} tokens used</Text>
    <Text size="sm">Monthly limit source: {usage.limit_source === 'user' ? 'custom user allowance' : 'Default monthly tokens'}.</Text>
    <Progress value={usage.limit ? Math.min(100, 100 * usage.used / usage.limit) : 0} color={usage.remaining_percent <= usage.threshold ? 'orange' : 'green'} aria-label="Monthly token usage" />
    <Group justify="space-between"><Text size="sm">{count(usage.remaining)} available</Text><Text size="sm">{count(usage.reserved)} reserved</Text></Group>
    <Text size="sm">{count(usage.calls)} model requests this month. Chats, tool rounds and auto-debug all count toward your allowance.</Text>
    {!usage.enabled && <Alert color="orange">AI access is disabled for your account. Manual controls and the deployment prompt remain available.</Alert>}
    <NumberInput label="Notify when remaining allowance is at or below" suffix="%" value={threshold} onChange={setThreshold} min={0} max={100} allowDecimal={false} description="Default: 25%. Set to 0 to turn off notifications." />
    {error && <Alert color="red">{error}</Alert>}
    <Button w="fit-content" loading={saving} onClick={async () => {
      setSaving(true); setError('');
      try { await ai('preferences', { threshold: Number(threshold) }); await qc.invalidateQueries({ queryKey: ['ai-status'] }); notifications.show({ message: 'Usage notification preference saved' }); }
      catch (e) { setError((e as Error).message); } finally { setSaving(false); }
    }}>Save notification preference</Button>
    <Text size="sm">Limits are managed by your administrator. Reserved tokens may include requests whose provider usage is still unknown.</Text>
  </Stack>;
}
