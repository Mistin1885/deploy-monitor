import { useEffect, useState } from "react";
import { Anchor, Group, Loader, Stack, Text } from "@mantine/core";
import { Link } from "react-router-dom";
import { useRead } from "@/lib/hooks";
import { Types } from "komodo_client";

export default function DeploymentProgress({ id }: { id: string }) {
  const [now, setNow] = useState(Date.now());
  const { data, error, dataUpdatedAt } = useRead("ListUpdates", {
    query: { "target.type": "Stack", "target.id": id, operation: "DeployStack" },
    page: 0,
  }, { refetchInterval: 5_000 });
  const run = data?.updates[0];
  const pending = !!run && run.status !== Types.UpdateStatus.Complete;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pending]);
  if (!pending) return null;
  const elapsed = Math.max(0, Math.floor((now - run.start_ts) / 1000));
  return <Stack className="bordered-light" p="sm" mb="md" bdrs="md" gap={4} role="status">
    <Group justify="space-between">
      <Group gap="xs"><Loader size="xs" /><Text fw={600}>{run.status === Types.UpdateStatus.Queued ? "Deployment queued" : "Deployment in progress"} · {Math.floor(elapsed / 60)}m {elapsed % 60}s</Text></Group>
      <Anchor component={Link} to={`/updates/${run.id}`}>View execution log</Anchor>
    </Group>
    <Text size="sm">Source checkout, hooks, image build and startup can take several minutes. Detailed stages arrive when the server returns them; this timer is elapsed time, not build progress. Do not submit another Deploy while this run is active.</Text>
    <Text size="sm">{error ? "Status refresh failed; the job may still be running. Check the execution log before retrying." : `Last checked: ${new Date(dataUpdatedAt).toLocaleTimeString()}`}</Text>
  </Stack>;
}
