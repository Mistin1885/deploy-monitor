import { useState } from 'react';
import { Alert, Badge, Button, Checkbox, Code, Group, Paper, Select, Stack, Text } from '@mantine/core';
import { ai } from './api';

export type ScriptSelection = {
  id: string; status: string; commit: string; selected: string[]; default_tool: string;
  candidates: { id: string; title: string; description: string; language: string; mode: string; entry: string; function: string; evidence: string[] }[];
};
export default function ScriptSelectionCard({ review, busy, refresh, continueChat }: {
  review: ScriptSelection; busy: boolean; refresh: () => void; continueChat: (message: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>(review.selected);
  const [defaultTool, setDefaultTool] = useState(review.default_tool);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = review.status === 'pending';
  const chosen = pending ? selected : review.selected;
  const first = pending ? defaultTool : review.default_tool;
  const toggle = (id: string, checked: boolean) => {
    const next = checked ? [...selected, id] : selected.filter(v => v !== id);
    setSelected(next); if (!next.includes(defaultTool)) setDefaultTool(next[0] ?? '');
  };
  const confirm = async () => {
    setSaving(true); setError('');
    try {
      await ai(`script-selections/${review.id}/confirm`, { selected, default_tool: defaultTool });
      refresh();
      await continueChat('I confirmed the website tools in the selection card. Prepare only those selected features and the selected default.');
    } catch (e) { setError((e as Error).message); } finally { setSaving(false); }
  };
  return <Paper withBorder p="sm" radius="sm"><Stack gap="sm">
    <Group justify="space-between"><Text fw={600}>Choose website tools</Text><Badge variant="light">{review.status}</Badge></Group>
    <Text size="sm">Select the features people should be able to run. Nothing is selected automatically. This step does not create or deploy a service.</Text>
    <Text size="xs">Inspected source: {review.commit.slice(0, 12)}</Text>
    {review.candidates.map(t => <Paper key={t.id} withBorder p="sm"><Stack gap={6}>
      <Checkbox label={t.title} checked={chosen.includes(t.id)} disabled={!pending || busy || saving} onChange={e => toggle(t.id, e.currentTarget.checked)} />
      <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{t.description}</Text>
      <Code style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{t.entry}{t.function ? ` → ${t.function}` : ''}</Code>
      <Text size="xs">{t.language === 'bash' ? 'Bash command' : t.mode === 'function' ? 'Python function' : 'Python command'}</Text>
      <Text size="xs">{t.evidence.join(' ')}</Text>
    </Stack></Paper>)}
    <Select label="Default tool" placeholder="Select at least one tool" data={review.candidates.filter(t => chosen.includes(t.id)).map(t => ({ value: t.id, label: t.title }))} value={first || null} onChange={v => setDefaultTool(v ?? '')} allowDeselect={false} disabled={!pending || busy || saving} />
    {error && <Alert color="red">{error}</Alert>}
    {pending ? <Button disabled={busy || !selected.length || !selected.includes(defaultTool)} loading={saving} onClick={confirm}>Confirm tools & continue</Button> : <Text size="sm">{review.status === 'confirmed' ? 'Feature selection saved. If the assistant has paused, send a message to continue. To change entries, ask for a new selection.' : 'This selection was replaced by a newer review.'}</Text>}
  </Stack></Paper>;
}
