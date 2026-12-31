import { useState } from "react";
import type { RowSelectionState } from "@tanstack/react-table";
import {
  Alert,
  Button,
  Checkbox,
  Code,
  Group,
  Menu,
  Modal,
  NumberInput,
  Paper,
  Progress,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import {
  Bell,
  RefreshCw,
  RotateCcw,
  Settings,
  Trash2,
  ShieldCheck,
} from "lucide-react";
import { DataTable, SortableHeader } from "mogh_ui";
import { ExecuteMenu } from "@/components/execute-menu";
import type { Action, State, Snapshot } from "./backup";

const alertLabels = {
  warning: "Storage warning threshold reached",
  exceeded: "Storage budget reached",
  failed: "Backup or restore failed",
  integrity: "Integrity check failed",
  cleanup: "Cleanup failed",
  cleaned: "Cleanup completed",
  success: "Backup completed",
  overdue: "Scheduled backup overdue by 15 minutes",
  unavailable: "Repository unavailable",
};
type Budget = {
  gb: number;
  threshold: number;
  maximum: number;
  minimum: number;
  auto: boolean;
};
export type Management = {
  budget?: Budget;
  alerts?: Record<keyof typeof alertLabels, boolean>;
  armed?: boolean;
  usage?: { bytes?: number; time?: number; error?: boolean };
  pins?: string[];
  location?: string;
};
type Props = { state: State; act: Action; busy: boolean };
const format = (n?: number | null) =>
  n == null
    ? "—"
    : n >= 1e9
      ? (n / 1e9).toFixed(2) + " GB"
      : n >= 1e6
        ? (n / 1e6).toFixed(2) + " MB"
        : n >= 1000
          ? (n / 1000).toFixed(1) + " KB"
          : n + " B";
const date = (s: Snapshot) => new Date(s.time).toLocaleString();
const day = (s: Snapshot) => {
  const d = new Date(s.time);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
};
const wrap = { overflowWrap: "anywhere" } as const;
export function SettingsSummary({
  op,
  message,
}: {
  op: string;
  message: string;
}) {
  const prefix = "Saved settings · ";
  if ((op === "budget" || op === "alerts") && message.startsWith(prefix)) {
    try {
      const settings = JSON.parse(message.slice(prefix.length));
      if (op === "budget")
        return (
          <Text size="sm">
            {settings.gb} GB · Warning at {settings.threshold}% ·{" "}
            {settings.auto
              ? "Remove up to " + settings.maximum + " per backup"
              : "Budget cleanup off"}{" "}
            · Keep at least {settings.minimum}
          </Text>
        );
      const keys = Object.keys(alertLabels) as Array<keyof typeof alertLabels>;
      return (
        <details>
          <summary style={{ cursor: "pointer" }}>
            {keys.filter((k) => settings[k]).length} of {keys.length} alerts
            enabled
          </summary>
          <Stack gap={4} mt="xs">
            {keys.map((k) => (
              <Group key={k} gap="sm" justify="space-between">
                <Text size="sm">{alertLabels[k]}</Text>
                <Text size="sm" fw={500}>
                  {settings[k] ? "On" : "Off"}
                </Text>
              </Group>
            ))}
          </Stack>
        </details>
      );
    } catch {
      /* Older activity messages can use plain text. */
    }
  }
  return (
    <Text size="sm" style={wrap}>
      {message}
    </Text>
  );
}
export function RestoreDialog({
  state,
  act,
  busy,
  selected,
  close,
}: Props & { selected?: Snapshot; close: () => void }) {
  const latest =
    selected &&
    state.snapshots.find(
      (s) =>
        s.host === selected.host &&
        JSON.stringify([...s.tags].sort()) ===
          JSON.stringify([...selected.tags].sort()),
    );
  return (
    <Modal
      opened={!!selected}
      onClose={close}
      title="Restore to a new directory"
      centered
    >
      <Stack>
        {selected && (
          <Text style={wrap}>
            {selected.host} · {date(selected)} ·{" "}
            <Code>{selected.id.slice(0, 12)}</Code>
          </Text>
        )}
        <Text>
          Download, decrypt and verify this snapshot under{" "}
          <Code style={wrap}>{state.restore_root}</Code>. Each restore uses a
          new directory and reserves 5 GiB of free space. Live files and
          containers stay untouched.
        </Text>
        {latest && latest.id !== selected?.id && (
          <Alert title="Latest recovery point">
            <Text size="sm">
              {date(latest)} · {latest.id.slice(0, 12)} will be protected on
              this agent. Any admin can restore it from Activity. Protection
              stays until manually released.
            </Text>
          </Alert>
        )}
        <Text size="sm">
          Import database dumps into an isolated database and review
          manifest.json before switching services.
        </Text>
        <Group justify="end">
          <Button variant="default" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={busy || !selected}
            onClick={() => {
              act("restore", { id: selected?.id });
              close();
            }}
          >
            Restore and verify
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
function Overview({ state, act, busy }: Props) {
  const [dialog, open] = useState<"budget" | "alerts" | null>(null);
  const [budget, set] = useState(state.budget!);
  const [alerts, toggle] = useState(state.alerts!);
  const saved = state.budget!;
  const used = state.usage?.bytes,
    total = saved.gb * 1e9;
  const pct = used == null ? 0 : (used * 100) / total;
  const fields = [
    ["gb", "Storage budget (GB)", 1, 1000000],
    ["threshold", "Warning threshold (%)", 1, 99],
    ["maximum", "Maximum deletions per backup", 1, 2],
    ["minimum", "Minimum snapshots to keep", 1, 1000],
  ] as const;
  const valid = fields.every(
    ([k, , min, max]) =>
      Number.isInteger(budget[k]) && budget[k] >= min && budget[k] <= max,
  );
  return (
    <Stack>
      <SimpleGrid cols={{ base: 2, md: 4 }}>
        {[
          ["Storage used", format(used)],
          ["Available", used == null ? "—" : format(Math.max(0, total - used))],
          ["Snapshots", state.target.bucket ? state.snapshots.length : "—"],
          [
            "Latest backup",
            state.snapshots[0] ? date(state.snapshots[0]) : "—",
          ],
        ].map(([name, value]) => (
          <Paper key={name} withBorder p="sm">
            <Text size="sm">{name}</Text>
            <Text fw={500}>{value}</Text>
          </Paper>
        ))}
      </SimpleGrid>
      <Paper withBorder p="md">
        <Stack gap="sm">
          <Group justify="space-between">
            <Text fw={500}>Storage usage</Text>
            <Text size="sm">
              {format(used)} / {saved.gb} GB{" "}
              {used != null && "(" + pct.toFixed(1) + "%)"}
            </Text>
          </Group>
          <Progress
            aria-label="Storage usage"
            value={Math.min(100, pct)}
            size="lg"
            color={
              pct >= 100
                ? "red"
                : pct >= Math.max(90, saved.threshold)
                  ? "orange"
                  : pct >= saved.threshold
                    ? "yellow"
                    : "blue"
            }
          />
          <Group justify="space-between">
            <Stack gap={3}>
              <Text size="sm" style={wrap}>
                {!state.target.bucket
                  ? "Connect a repository to measure storage."
                  : state.usage?.error
                    ? "Usage unavailable. Refresh to retry."
                    : state.usage?.time
                      ? "Last checked " +
                        new Date(state.usage.time * 1000).toLocaleString()
                      : "Refresh to load storage usage."}
              </Text>
              <Text size="sm">
                Budget cleanup ·{" "}
                {!saved.auto
                  ? "Off"
                  : state.armed
                    ? "On"
                    : state.target.bucket
                      ? "Review and save Storage budget to activate"
                      : "Waiting for repository"}
              </Text>
            </Stack>
            <Group gap="xs">
              <Button
                variant="default"
                disabled={busy}
                leftSection={<Settings size={16} />}
                onClick={() => {
                  set(saved);
                  open("budget");
                }}
              >
                Storage budget
              </Button>
              <Button
                variant="default"
                disabled={busy}
                leftSection={<Bell size={16} />}
                onClick={() => {
                  toggle(state.alerts!);
                  open("alerts");
                }}
              >
                Alerts
              </Button>
            </Group>
          </Group>
        </Stack>
      </Paper>
      <Modal
        opened={!!dialog}
        onClose={() => open(null)}
        title={dialog === "budget" ? "Storage budget" : "Backup alerts"}
        centered
      >
        <Stack>
          {dialog === "budget" ? (
            <>
              <SimpleGrid cols={{ base: 1, xs: 2 }}>
                {fields.map(([k, label, min, max]) => (
                  <NumberInput
                    key={k}
                    label={label}
                    min={min}
                    max={max}
                    allowDecimal={false}
                    allowNegative={false}
                    value={budget[k]}
                    onChange={(v) => set({ ...budget, [k]: v })}
                  />
                ))}
              </SimpleGrid>
              <Checkbox
                label="Automatic budget cleanup"
                checked={budget.auto}
                onChange={(e) =>
                  set({ ...budget, auto: e.currentTarget.checked })
                }
              />
              <Text size="sm">
                This folder shares the R2 Standard 10 GB-month free tier with
                your other storage. Daily peaks count. Allow room for uploads
                and cleanup.
              </Text>
              {budget.auto && (
                <Alert
                  color="orange"
                  title={
                    state.target.bucket
                      ? "Saving enables cleanup for this repository"
                      : "Confirm again after connecting"
                  }
                >
                  After a verified manual or scheduled backup, the oldest
                  snapshots for this host and policy may expire early, even
                  within daily, weekly or monthly retention. Protected snapshots
                  and the minimum count are kept. The budget is a soft limit.
                </Alert>
              )}
            </>
          ) : (
            <>
              <Text size="sm">
                Show warnings and failures in Alerts and the notification bell.
                Completion notices appear in Alerts. Enabled alerters follow
                their Custom event filters.
              </Text>
              {(
                Object.keys(alertLabels) as Array<keyof typeof alertLabels>
              ).map((k) => (
                <Checkbox
                  key={k}
                  checked={alerts[k]}
                  label={
                    k === "warning"
                      ? "Storage usage reaches " + saved.threshold + "%"
                      : alertLabels[k]
                  }
                  onChange={(e) =>
                    toggle({ ...alerts, [k]: e.currentTarget.checked })
                  }
                />
              ))}
            </>
          )}
          <Group justify="end">
            <Button variant="default" onClick={() => open(null)}>
              Cancel
            </Button>
            <Button
              disabled={busy || (dialog === "budget" && !valid)}
              onClick={() => {
                if (dialog)
                  act(dialog, {
                    settings: dialog === "budget" ? budget : alerts,
                  });
                open(null);
              }}
            >
              Save
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
export function Manage(props: Props) {
  const { state, busy, act } = props;
  const [search, filter] = useState(""),
    [host, setHost] = useState<string | null>(null),
    [policy, setPolicy] = useState<string | null>(null);
  const [from, start] = useState(""),
    [to, end] = useState("");
  const [selection, select] = useState<RowSelectionState>({});
  const [selected, pick] = useState<Snapshot>();
  const [pending, review] = useState<{
    op: "release" | "delete";
    rows: Snapshot[];
  }>();
  const [confirm, type] = useState("");
  const rows = state.snapshots.filter(
    (s) =>
      (!host || host === s.host) &&
      (!policy || s.tags.includes(policy)) &&
      (!from || day(s) >= from) &&
      (!to || day(s) <= to) &&
      [s.host, s.id, s.time, ...s.tags, ...s.paths]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const pinned = (s: Snapshot) => !!state.pins?.includes(s.id);
  const chosen = rows.filter((s) => selection[s.id] && !pinned(s));
  const release = pending?.op === "release";
  const connected = !!state.target.bucket;
  const confirmAction = (op: "delete" | "release", items: Snapshot[]) => {
    type("");
    review({ op, rows: items });
  };
  return (
    <Stack>
      {state.budget && state.alerts ? (
        <Overview {...props} />
      ) : (
        <Alert color="orange">
          Update the host Backup Agent to manage storage, alerts and deletion.
        </Alert>
      )}
      <Group justify="space-between">
        <Text fw={500}>Snapshots ({state.snapshots.length})</Text>
        <Group gap="xs">
          <Button
            variant="default"
            disabled={busy || !connected}
            leftSection={<RefreshCw size={15} />}
            onClick={() => act("list")}
          >
            Refresh
          </Button>
          <Button
            variant="default"
            disabled={
              busy ||
              !state.budget ||
              !state.snapshots.some((r) => r.size == null)
            }
            onClick={() => act("sizes")}
          >
            Calculate sizes
          </Button>
          <ExecuteMenu disabled={busy || !state.budget || !chosen.length}>
            <Menu.Item
              color="red"
              leftSection={<Trash2 size={16} />}
              onClick={() => confirmAction("delete", chosen)}
            >
              Delete snapshots ({chosen.length})
            </Menu.Item>
          </ExecuteMenu>
        </Group>
      </Group>
      <Group gap="sm" align="end">
        <TextInput
          label="Search"
          placeholder="Snapshot, host or path"
          value={search}
          onChange={(e) => filter(e.currentTarget.value)}
        />
        <Select
          label="Source host"
          clearable
          searchable
          placeholder="All hosts"
          value={host}
          onChange={setHost}
          data={[
            ...new Set(state.snapshots.map((s) => s.host).filter(Boolean)),
          ]}
        />
        <Select
          label="Policy"
          clearable
          searchable
          placeholder="All policies"
          value={policy}
          onChange={setPolicy}
          data={[...new Set(state.snapshots.flatMap((s) => s.tags))]}
        />
        <TextInput
          label="From"
          type="date"
          value={from}
          onChange={(e) => start(e.currentTarget.value)}
        />
        <TextInput
          label="To"
          type="date"
          value={to}
          onChange={(e) => end(e.currentTarget.value)}
        />
      </Group>
      <Text size="sm">
        Restore size is uncompressed. Added size records new data at backup
        time, not the space freed by deletion. Older snapshots may lack this
        value.
      </Text>
      <DataTable<Snapshot, unknown>
        tableKey="backup-manage"
        data={rows}
        selectOptions={{
          selectKey: (r) => r.id,
          disableRow: (r) => !pinned(r.original),
          state: [selection, select],
        }}
        columns={[
          {
            accessorKey: "time",
            header: ({ column }) => (
              <SortableHeader column={column} title="Created" />
            ),
            cell: ({ row }) => date(row.original),
          },
          {
            accessorKey: "host",
            header: ({ column }) => (
              <SortableHeader column={column} title="Source host" />
            ),
          },
          {
            id: "id",
            accessorFn: (r) => r.id,
            header: "Snapshot ID",
            cell: ({ row: { original: r } }) => (
              <details>
                <summary style={{ cursor: "pointer" }}>
                  {r.id.slice(0, 12)}
                </summary>
                <Stack gap={4} maw={320}>
                  <Code style={wrap}>{r.id}</Code>
                  {r.paths.map((p) => (
                    <Text size="sm" style={wrap} key={p}>
                      {p.replace(/[a-f0-9]{64}/gi, "volume")}
                    </Text>
                  ))}
                </Stack>
              </details>
            ),
          },
          {
            id: "tags",
            accessorFn: (r) => r.tags.join(", "),
            header: ({ column }) => (
              <SortableHeader column={column} title="Policy" />
            ),
          },
          {
            accessorKey: "size",
            header: ({ column }) => (
              <SortableHeader column={column} title="Restore size" />
            ),
            cell: ({ row }) => format(row.original.size),
          },
          {
            accessorKey: "added",
            header: ({ column }) => (
              <SortableHeader column={column} title="Added size" />
            ),
            cell: ({ row }) => format(row.original.added),
          },
          {
            id: "action",
            header: "",
            cell: ({ row: { original: r } }) => (
              <Group gap="xs" wrap="nowrap">
                {pinned(r) && (
                  <Button
                    variant="default"
                    size="xs"
                    leftSection={<ShieldCheck size={14} />}
                    disabled={busy}
                    onClick={() => confirmAction("release", [r])}
                  >
                    Protected
                  </Button>
                )}
                <Button
                  variant="default"
                  size="xs"
                  disabled={busy}
                  leftSection={<RotateCcw size={14} />}
                  onClick={() => pick(r)}
                >
                  Restore
                </Button>
              </Group>
            ),
          },
        ]}
      />
      <RestoreDialog
        {...props}
        selected={selected}
        close={() => pick(undefined)}
      />
      <Modal
        opened={!!pending}
        onClose={() => review(undefined)}
        centered
        title={release ? "Release recovery protection" : "Delete snapshots"}
      >
        {pending && (
          <Stack>
            <Alert
              color="red"
              title={
                release
                  ? "This allows future deletion"
                  : "This action cannot be undone"
              }
            >
              {release
                ? "This recovery point will become eligible for automatic cleanup and manual deletion."
                : "Permanently remove the selected recovery points. Shared data may still use storage."}
            </Alert>
            <Text size="sm" style={wrap}>
              {state.target.bucket}/{state.target.prefix} ·{" "}
              {pending.rows.length} selected
            </Text>
            {!release && pending.rows.length === state.snapshots.length && (
              <Text c="red" fw={600}>
                This removes the last available backup.
              </Text>
            )}
            <Stack gap="xs" mah={220} style={{ overflowY: "auto" }}>
              {pending.rows.map((s) => (
                <Text size="sm" style={wrap} key={s.id}>
                  {date(s)} · {s.host} · {s.id.slice(0, 12)}
                </Text>
              ))}
            </Stack>
            <TextInput
              label="Type confirm to continue"
              value={confirm}
              onChange={(e) => type(e.currentTarget.value)}
              autoComplete="off"
            />
            <Group justify="end">
              <Button variant="default" onClick={() => review(undefined)}>
                Cancel
              </Button>
              <Button
                color="red"
                disabled={busy || confirm !== "confirm"}
                onClick={() => {
                  act(pending.op, {
                    confirm,
                    ...(release
                      ? { id: pending.rows[0].id }
                      : { ids: pending.rows.map((r) => r.id) }),
                  });
                  review(undefined);
                  select({});
                }}
              >
                {release
                  ? "Release protection"
                  : "Delete " + pending.rows.length + " snapshots"}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
