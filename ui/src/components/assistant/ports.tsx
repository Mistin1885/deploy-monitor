import { useState } from 'react';
import { Alert, Button, Group, NumberInput, Stack, Text } from '@mantine/core';
import { ai } from './api';

type Port = { service: string; target: number; published: number | null; protocol: string; host_ip: string; conflicts: string[]; suggestions: number[] };
export type PortReport = { ports: Port[]; warnings: string[]; inventory_available: boolean };
function PortChoice({ row, stack, session, refresh }: { row: Port; stack: string; session: string; refresh: () => void }) {
  const [port, setPort] = useState<string | number>(row.suggestions[0] || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Stack gap="xs" className="bordered-light" p="sm" bdrs="md">
    <Text fw={500}>{row.service} · {row.published ?? 'Dynamic'} → {row.target}/{row.protocol}</Text>
    {!!row.conflicts.length && <Text size="sm">Conflicts with: {row.conflicts.join(', ')}</Text>}
    <Text size="sm">Suggested host ports: {row.suggestions.join(', ') || 'Choose manually'}. The container port stays {row.target}.</Text>
    <NumberInput label="New host port" value={port} onChange={setPort} min={1024} max={65535} allowDecimal={false} />
    <Group justify="end"><Button variant="default" loading={busy} disabled={!port || Number(port) === row.published} onClick={async () => {
      setBusy(true); setError('');
      try { await ai('ports/plan', { session, stack, service: row.service, target: row.target, protocol: row.protocol, published: Number(port) }); refresh(); }
      catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }}>Review port change</Button></Group>
    {error && <Alert color="red">{error}</Alert>}
  </Stack>;
}
export default function PortSuggestions({ report, stack, session, refresh }: { report: PortReport; stack: string; session: string; refresh: () => void }) {
  return <Stack gap="sm">
    <Text fw={600}>Review port settings</Text>
    <Text size="sm">Would you like to use another host port? Choose a suggestion or enter a port, then confirm the deployment name. Saving the setting does not restart services.</Text>
    {report.ports.map(r => <PortChoice key={`${r.service}/${r.target}/${r.protocol}`} row={r} stack={stack} session={session} refresh={refresh} />)}
    {report.warnings.map(w => <Text size="sm" key={w}>{w}</Text>)}
  </Stack>;
}
