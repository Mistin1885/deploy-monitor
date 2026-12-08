import { useState } from 'react';
import { Alert, Autocomplete, Badge, Button, Group, Paper, Stack, Text } from '@mantine/core';
import { ai } from './api';

export type BranchSelection = {
  id: string; repo: string; status: string; branches: string[]; default_branch: string;
  requested_branch: string; branch: string; commit: string; pinned_commit?: string; has_more: boolean;
};

export default function BranchSelectionCard({ review, busy, refresh, continueChat }: {
  review: BranchSelection; busy: boolean; refresh: () => void; continueChat: (message: string) => Promise<void>;
}) {
  const [branch, setBranch] = useState(review.requested_branch);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = review.status === 'pending';
  const confirm = async () => {
    setSaving(true); setError('');
    try {
      const result = await ai<{ branch: string }>(`branch-selections/${review.id}/confirm`, { branch });
      refresh();
      await continueChat(`I confirmed branch ${result.branch} in the source selection card. Inspect this confirmed source without requesting the same selection again. Continue my current request with its existing scope; this confirms source inspection only.`);
    } catch (e) { setError((e as Error).message); } finally { setSaving(false); }
  };
  return <Paper withBorder p="sm" radius="sm"><Stack gap="sm">
    <Group justify="space-between"><Text fw={600}>Confirm repository branch</Text><Badge variant="light">{review.status}</Badge></Group>
    <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{review.repo}</Text>
    <Text size="sm" style={{ overflowWrap: 'anywhere' }}>GitHub default: {review.default_branch}</Text>
    <Autocomplete label="Branch to inspect" placeholder="Select or enter an existing branch" data={review.branches}
      value={pending ? branch : review.branch || review.requested_branch} onChange={setBranch} disabled={!pending || busy || saving}
      description={review.has_more ? 'Showing the first 100 branches and the default. Enter the exact name to select another branch.' : 'Select a branch, or enter its exact name. GitHub verifies it when you confirm.'} />
    {review.pinned_commit && <Text size="sm">The existing deployment's pinned revision is preserved when you keep its configured branch.</Text>}
    <Text size="sm">Confirm the source before repository inspection. Deployment and file changes are reviewed separately.</Text>
    {error && <Alert color="red">{error}</Alert>}
    {pending ? <Button disabled={busy || !branch.trim()} loading={saving} onClick={confirm}>Confirm branch & continue</Button> :
      <Text size="sm" style={{ overflowWrap: 'anywhere' }}>{review.status === 'confirmed' ? `Source confirmed at ${review.commit.slice(0, 12)}. If paused, send a message to continue.` : 'This selection was replaced by a newer review.'}</Text>}
  </Stack></Paper>;
}
