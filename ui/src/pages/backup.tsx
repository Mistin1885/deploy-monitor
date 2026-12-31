import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { RowSelectionState } from "@tanstack/react-table";
import {
  Accordion,
  Alert,
  Anchor,
  Button,
  Code,
  Checkbox,
  Group,
  Menu,
  Modal,
  NumberInput,
  Paper,
  PasswordInput,
  Radio,
  Select,
  SimpleGrid,
  Stack,
  Tabs,
  Text,
  TextInput,
} from "@mantine/core";
import { Cloud, RefreshCw, RotateCcw, ShieldCheck } from "lucide-react";
import { DataTable, Page, SortableHeader } from "mogh_ui";
import { ICONS } from "@/lib/icons";
import { useSetTitle, useUser } from "@/lib/hooks";
import { access } from "@/components/permissions/access-api";
import { ResourceStatus } from "@/components/resource-status";
import { ExecuteMenu } from "@/components/execute-menu";

import { SourcePanel, type Project } from "./backup-sources";
import {
  Manage,
  RestoreDialog,
  SettingsSummary,
  type Management,
} from "./backup-manage";
export type Snapshot = {
  size?: number | null;
  added?: number | null;
  id: string;
  host: string;
  time: string;
  tags: string[];
  paths: string[];
};
type Target = { account?: string; bucket?: string; prefix?: string };
type Job = {
  actor?: string;
  snapshot?: string;
  recovery?: string;
  location?: string;
  deleted_ids?: string[];
  op: string;
  status: string;
  time: number;
  message: string;
};
export type State = Management & {
  offline?: boolean;
  connection_test?: boolean;
  local_policy?: boolean;
  target: Target;
  revision: string;
  busy: boolean;
  restic: boolean;
  restore_root: string;
  projects: string[];
  source_ids?: string[] | null;
  hours: number;
  due: number;
  keep: Record<string, number>;
  job?: Job;
  history: Job[];
  snapshots: Snapshot[];
};
type Inventory = {
  source_selection?: boolean;
  inventory: string;
  rows: Project[];
};
export type Action = (
  op: string,
  input?: Record<string, unknown>,
) => Promise<void>;
const wrap = { overflowWrap: "anywhere", whiteSpace: "normal" } as const;
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString();
const operations: Record<string, string> = {
  budget: "Save storage budget",
  alerts: "Save alerts",
  delete: "Delete snapshots",
  cleanup: "Cleanup",
  release: "Release protection",
  sizes: "Calculate sizes",
  init: "Initialize new backup repository",
  connect: "Use existing backup repository",
  run: "Back up now",
  scheduled: "Scheduled backup",
  list: "Refresh snapshots",
  check: "Check repository",
  restore: "Restore snapshot",
  scope: "Save backup policy",
};
async function api<T>(op: string, input: Record<string, unknown> = {}) {
  const result = await access<T & { error?: string }>("backup", {
    op,
    ...input,
  });
  if (result.error) throw new Error(result.error);
  return result;
}
function Guide() {
  return (
    <Accordion variant="contained">
      <Accordion.Item value="r2">
        <Accordion.Control>
          How to set up Cloudflare R2 Standard
        </Accordion.Control>
        <Accordion.Panel>
          <Stack gap="xs">
            <Text size="sm">
              1. Open{" "}
              <Anchor
                href="https://dash.cloudflare.com/"
                target="_blank"
                rel="noopener noreferrer"
              >
                Cloudflare
              </Anchor>{" "}
              → R2 Object Storage → Overview → Create bucket. Choose Standard,
              keep the bucket private and copy its name and Account ID. Use the
              default global S3 endpoint.
            </Text>
            <Text size="sm">
              2. Under Account Details → API Tokens → Manage → Create Account
              API token, select Object Read &amp; Write and limit access to this
              bucket. Copy the Access Key ID and Secret Access Key.{" "}
              <Anchor
                href="https://developers.cloudflare.com/r2/api/tokens/"
                target="_blank"
                rel="noopener noreferrer"
              >
                Token instructions
              </Anchor>
            </Text>
            <Text size="sm">
              3. Use a dedicated folder. Store the Restic password outside this
              server. For recovery, enter the original bucket, folder and
              password with valid S3 keys, then open Manage. No local deployment
              is required.
            </Text>
            <Text size="sm">
              Use an approved account. Backups can contain credentials, user
              files and database records. Never enable automatic object expiry
              on the repository.
            </Text>
          </Stack>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}
function Connection({
  supported,
  target,
  act,
  busy,
}: {
  supported: boolean;
  target: Target;
  act: Action;
  busy: boolean;
}) {
  const [mode, setMode] = useState("connect");
  const [fields, set] = useState({
    account: target.account ?? "",
    bucket: target.bucket ?? "",
    prefix: target.prefix ?? "platform",
    access: "",
    secret: "",
    password: "",
    repeat: "",
  });
  type Folder = "existing" | "empty" | "occupied";
  const [folder, setFolder] = useState<Folder>();
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState("");
  const locked = busy || testing || !window.isSecureContext || !supported;
  const { account, bucket, prefix, access, secret } = fields;
  const ready = [account, bucket, access, secret].every((v) => v.trim());
  const choose = (value: string) => {
    if (value !== mode) set((old) => ({ ...old, password: "", repeat: "" }));
    setMode(value);
  };
  const test = async () => {
    setTesting(true);
    setTestError("");
    setFolder(undefined);
    try {
      const result = await api<{ folder?: Folder }>("test", {
        account,
        bucket,
        prefix,
        access,
        secret,
      });
      if (!result.folder)
        throw new Error(
          "No response from the Backup Agent. Check the service and retry.",
        );
      setFolder(result.folder);
      if (result.folder === "existing") choose("connect");
      if (result.folder === "empty") choose("init");
    } catch (e) {
      setTestError((e as Error).message);
    } finally {
      setTesting(false);
    }
  };
  const input = (key: keyof typeof fields, label: string, secret = false) => {
    const props = {
      label,
      value: fields[key],
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.currentTarget.value;
        if (key !== "password" && key !== "repeat") {
          setFolder(undefined);
          setTestError("");
          set({ ...fields, [key]: value, password: "", repeat: "" });
        } else set({ ...fields, [key]: value });
      },
      autoComplete: "off",
      disabled: locked,
    };
    return secret ? <PasswordInput {...props} /> : <TextInput {...props} />;
  };
  return (
    <Stack>
      <Alert title="An existing Cloudflare R2 bucket is required">
        Create the bucket and S3 credentials in Cloudflare first. Then test the
        folder below to open or initialize a Restic repository inside that
        bucket.
      </Alert>
      <Guide />
      {!supported && (
        <Alert color="orange">
          Update and restart the host Backup Agent to enable connection testing.
          See backup/INSTALL.md.
        </Alert>
      )}
      {!window.isSecureContext && (
        <Alert color="orange">
          Use HTTPS or localhost before entering secrets. For a remote server
          use an SSH tunnel and open the forwarded localhost address.
        </Alert>
      )}
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        {input("account", "Account ID")}
        {input("bucket", "Bucket name")}
      </SimpleGrid>
      {input("prefix", "Repository folder (blank for bucket root)")}
      <Text size="sm" style={wrap}>
        Destination · {fields.bucket || "bucket"}/{fields.prefix}
      </Text>
      {input("access", "Access Key ID", true)}
      {input("secret", "Secret Access Key", true)}
      <Group gap="sm">
        <Button
          variant="default"
          loading={testing}
          disabled={locked || !ready}
          onClick={test}
          leftSection={<ShieldCheck size={16} />}
        >
          Test connection
        </Button>
        <Text size="xs" style={{ flex: "1 1 220px" }}>
          Checks R2 listing access and selects the matching option. No writes,
          password check or schedule changes.
        </Text>
      </Group>
      {testError && (
        <Alert color="red" role="alert">
          {testError}
        </Alert>
      )}
      {folder && (
        <Alert
          role="status"
          color={folder === "occupied" ? "orange" : "green"}
          title="R2 folder listing succeeded"
        >
          {folder === "existing"
            ? "Restic files detected. Use the original password to open this repository."
            : folder === "empty"
              ? "This folder is empty. Initialize it only for a new backup. For recovery, check the bucket and folder."
              : "This folder contains data but no recognizable Restic repository. Check the path or choose an empty folder. Initialization is blocked."}
        </Alert>
      )}
      <Radio.Group
        value={mode}
        onChange={choose}
        aria-label="Restic repository"
      >
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
          {(["connect", "init"] as const).map((value) => (
            <Radio.Card
              key={value}
              value={value}
              disabled={
                locked ||
                (!!folder &&
                  folder !== (value === "connect" ? "existing" : "empty"))
              }
              p="sm"
              radius="md"
              withBorder
              style={{
                borderColor:
                  mode === value
                    ? "var(--mantine-primary-color-filled)"
                    : undefined,
              }}
            >
              <Group wrap="nowrap" align="flex-start" gap="xs">
                <Radio.Indicator size="sm" />
                <Stack gap={4}>
                  <Text size="sm" fw={600}>
                    {operations[value]}
                  </Text>
                  <Text size="xs">
                    {value === "connect"
                      ? "Restore snapshots or resume backups after migration. Use the same bucket, folder and original Restic password."
                      : "Start a separate backup in an empty folder. Set a new Restic password and keep it outside this host."}
                  </Text>
                </Stack>
              </Group>
            </Radio.Card>
          ))}
        </SimpleGrid>
      </Radio.Group>
      {input(
        "password",
        mode === "init"
          ? "New Restic password (16+ characters)"
          : "Original Restic password",
        true,
      )}
      {mode === "init" && input("repeat", "Confirm password", true)}
      <Text size="sm">
        Credentials are saved on this host. Your saved policy and snapshots stay
        intact. For a new destination, review and save the policy to start
        scheduled backups.
      </Text>
      <Button
        disabled={
          locked ||
          !ready ||
          !fields.password.trim() ||
          folder !== (mode === "connect" ? "existing" : "empty") ||
          (mode === "init" &&
            (fields.password.length < 16 || fields.password !== fields.repeat))
        }
        onClick={() => act(mode, { ...fields, repeat: undefined })}
      >
        {mode === "connect" ? "Connect repository" : "Initialize repository"}
      </Button>
    </Stack>
  );
}

function Scope({
  state,
  act,
  busy,
}: {
  state: State;
  act: Action;
  busy: boolean;
}) {
  const userId = useUser().data?._id?.$oid;
  const needsUpdate = !state.local_policy && !state.target.bucket;
  const q = useQuery({
    queryKey: ["backup-discover", userId, state.revision],
    queryFn: () => api<Inventory>("discover"),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const [overrides, setOverrides] = useState(new Map<string, string[]>());
  const [expanded, expand] = useState(new Set<string>());
  const [accepted, accept] = useState(false);
  const [search, searchFor] = useState(""),
    [filter, filterBy] = useState("All"),
    [hours, schedule] = useState(String(state.hours));
  const [keep, retain] = useState({
    daily: state.keep.daily ?? 14,
    weekly: state.keep.weekly ?? 8,
    monthly: state.keep.monthly ?? 6,
  });
  const [confirm, show] = useState(false);
  const rows = q.data?.rows ?? [];
  const allIds = (p: Project) =>
    (p.entries ?? []).filter((s) => !s.blocked).map((s) => s.id);
  const ids = (p: Project) => {
    const changed = overrides.get(p.name);
    return allIds(p).filter((id) =>
      changed
        ? changed.includes(id)
        : state.projects.includes(p.name) &&
          (!state.source_ids || state.source_ids.includes(id)),
    );
  };
  const status = (p: Project) =>
    p.blocked
      ? "NO RESOURCE"
      : !ids(p).length
        ? "Excluded"
        : ids(p).length === p.entries?.length
          ? "Included"
          : "Partial";
  const visible = rows.filter(
    (p) =>
      (filter === "All" || status(p) === filter) &&
      [
        p.name,
        p.kind,
        ...p.sources,
        ...(p.entries ?? []).flatMap((s) => [
          ...s.methods,
          ...s.mounts.flatMap((m) => [m.service, m.dest, m.volume]),
        ]),
      ]
        .join(" ")
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const included = rows.filter((p) => ids(p).length);
  const projects = included.map((p) => p.name);
  const source_ids = included.flatMap(ids);
  const omitted = included.flatMap((p) =>
    (p.entries ?? [])
      .filter((s) => !ids(p).includes(s.id))
      .map((s) => p.name + " · " + s.path),
  );
  const selected = visible.filter((p) => ids(p).length);
  const selection: RowSelectionState = Object.fromEntries(
    selected.map((p) => [p.name, true]),
  );
  const apply = (list: Project[], value: (p: Project) => boolean) =>
    setOverrides((old) => {
      const next = new Map(old);
      for (const p of list)
        if (!p.blocked) next.set(p.name, value(p) ? allIds(p) : []);
      return next;
    });
  const change = (value: boolean) => apply(visible, () => value);
  const missing = state.projects.filter(
    (name) => !rows.some((p) => p.name === name && !p.blocked),
  );
  return (
    <Stack>
      <Group justify="space-between">
        <Group gap="xs">
          <TextInput
            aria-label="Search scope"
            placeholder="Search projects or paths"
            value={search}
            onChange={(e) => searchFor(e.currentTarget.value)}
          />
          <Select
            aria-label="Filter scope"
            data={["All", "Included", "Partial", "Excluded", "NO RESOURCE"]}
            value={filter}
            onChange={(v) => filterBy(v ?? "All")}
            allowDeselect={false}
            w={162}
          />
          <Button
            variant="default"
            loading={q.isFetching}
            onClick={() => q.refetch()}
            leftSection={<RefreshCw size={15} />}
          >
            Refresh
          </Button>
        </Group>
        <Group gap="xs">
          <Button
            variant="default"
            disabled={!visible.some((p) => !p.blocked)}
            onClick={() => change(true)}
          >
            Include visible
          </Button>
          <ExecuteMenu disabled={!selected.length || busy}>
            <Menu.Item onClick={() => change(false)}>
              Exclude selected visible projects ({selected.length})
            </Menu.Item>
          </ExecuteMenu>
        </Group>
      </Group>
      {q.error && <Alert color="red">{q.error.message}</Alert>}
      {!!missing.length && !q.isLoading && (
        <Alert color="orange">
          Previously selected but unavailable · {missing.join(", ")}
        </Alert>
      )}
      <Text size="sm">
        {projects.length} projects · {source_ids.length} sources included across
        all filters. Expand a project to review host paths. Platform databases
        may retain settings of excluded deployments.
      </Text>
      {q.data && !q.data.source_selection && (
        <Alert color="orange">
          Update and restart the host Backup Agent before selecting sources.
        </Alert>
      )}
      <div className="backup-scope">
        <DataTable<Project, unknown>
          tableKey="backup-scope"
          data={visible}
          loading={q.isLoading}
          selectOptions={{
            selectKey: (p) => p.name,
            // mogh_ui passes this predicate to TanStack enableRowSelection.
            disableRow: (r) => !r.original.blocked,
            state: [
              selection,
              (updater) => {
                const next =
                  typeof updater === "function" ? updater(selection) : updater;
                apply(
                  visible.filter((p) => !!next[p.name] !== !!selection[p.name]),
                  (p) => !!next[p.name],
                );
              },
            ],
          }}
          columns={[
            {
              accessorKey: "name",
              header: ({ column }) => (
                <SortableHeader column={column} title="Deployment / Project" />
              ),
              cell: ({ row: { original: p } }) => (
                <SourcePanel
                  project={p}
                  ids={ids(p)}
                  open={expanded.has(p.name)}
                  toggle={() =>
                    expand((old) => {
                      const next = new Set(old);
                      if (!next.delete(p.name)) next.add(p.name);
                      return next;
                    })
                  }
                  change={(v) =>
                    setOverrides((old) => new Map(old).set(p.name, v))
                  }
                />
              ),
            },
            {
              accessorKey: "kind",
              header: ({ column }) => (
                <SortableHeader column={column} title="Type" />
              ),
            },
            {
              id: "sources",
              accessorFn: (p) => p.sources.length,
              cell: ({ row }) => (
                <>
                  {ids(row.original).length} / {row.original.sources.length}
                </>
              ),
              header: ({ column }) => (
                <SortableHeader column={column} title="Sources" />
              ),
            },
            {
              id: "status",
              accessorFn: status,
              header: ({ column }) => (
                <SortableHeader column={column} title="Status" />
              ),
              cell: ({ row }) => (
                <ResourceStatus status={status(row.original)} />
              ),
            },
          ]}
        />
      </div>
      <Paper withBorder p="md">
        <Stack gap="sm">
          <Text fw={500}>Schedule and retention</Text>
          <SimpleGrid cols={{ base: 2, md: 4 }}>
            <Select
              label="Run every"
              allowDeselect={false}
              value={hours}
              onChange={(v) => schedule(v ?? "0")}
              data={[0, 4, 6, 12, 24, 168].map((h) => ({
                value: String(h),
                label:
                  h === 0 ? "Manual only" : h === 168 ? "Week" : h + " hours",
              }))}
            />
            {(["daily", "weekly", "monthly"] as const).map((k) => (
              <NumberInput
                key={k}
                label={k[0].toUpperCase() + k.slice(1) + " copies"}
                min={0}
                max={365}
                allowDecimal={false}
                value={keep[k]}
                onChange={(v) => retain({ ...keep, [k]: Number(v) })}
              />
            ))}
          </SimpleGrid>
          <Text size="sm">
            Also keep the latest 3 and everything from the last 7 days. After
            successful scheduled backups and checks, expire older snapshots for
            this host and policy, then prune unused data. Budget cleanup in
            Manage can shorten retention after any verified backup.
          </Text>
          {needsUpdate && (
            <Alert color="orange">
              Update and restart the host Backup Agent to save policies without
              a repository.
            </Alert>
          )}
          <Group justify="end">
            <Button
              disabled={
                needsUpdate ||
                !projects.length ||
                busy ||
                !!q.error ||
                q.isFetching ||
                !q.data?.source_selection
              }
              onClick={() => {
                accept(false);
                show(true);
              }}
            >
              Review and save
            </Button>
          </Group>
        </Stack>
      </Paper>
      <Modal
        opened={confirm}
        onClose={() => show(false)}
        title="Review backup policy"
        centered
      >
        <Stack>
          <Text style={wrap}>
            {state.target.bucket
              ? state.target.bucket + "/" + (state.target.prefix ?? "")
              : "Local policy · No repository connected"}{" "}
            · {hours === "0" ? "Manual only" : "Every " + hours + " hours"}
          </Text>
          <Text style={wrap}>
            All included projects ({projects.length}) · {projects.join(", ")}
          </Text>
          <Text style={wrap}>
            Excluded ·{" "}
            {[
              ...new Set([
                ...rows
                  .filter((p) => !projects.includes(p.name))
                  .map((p) => p.name),
                ...missing,
              ]),
            ].join(", ") || "None"}
          </Text>
          {!!omitted.length && (
            <>
              <Alert
                color="orange"
                title={`Excluded sources (${omitted.length})`}
              >
                Missing databases, keys or configuration can prevent recovery.
                <Stack gap={4} mt="xs" mah={180} style={{ overflowY: "auto" }}>
                  {omitted.map((path) => (
                    <Text key={path} ff="monospace" size="xs" style={wrap}>
                      {path}
                    </Text>
                  ))}
                </Stack>
              </Alert>
              <Checkbox
                checked={accepted}
                onChange={(e) => accept(e.currentTarget.checked)}
                label="I understand that these projects may not be fully recoverable."
              />
            </>
          )}
          <Text size="sm">
            Includes selections outside the current filter. Saving replaces the
            previous scope on this host.{" "}
            {!state.target.bucket
              ? "No uploads or cleanup will run. Connect a repository before running a backup."
              : hours === "0"
                ? "Scheduled backups will be off."
                : "The next backup will run in " + hours + " hours."}{" "}
            Scheduled cleanup uses {keep.daily} daily, {keep.weekly} weekly and{" "}
            {keep.monthly} monthly copies.
          </Text>
          <Group justify="end">
            <Button variant="default" onClick={() => show(false)}>
              Cancel
            </Button>
            <Button
              disabled={busy || needsUpdate || (!!omitted.length && !accepted)}
              onClick={() => {
                show(false);
                act("scope", {
                  inventory: q.data?.inventory,
                  projects,
                  source_ids,
                  accept_partial: accepted,
                  hours: Number(hours),
                  keep,
                });
              }}
            >
              Save policy
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

function Activity({
  state,
  act,
  busy,
}: {
  state: State;
  act: Action;
  busy: boolean;
}) {
  const [choice, pick] = useState<Snapshot>();
  return (
    <Stack>
      {!state.history.length ? (
        <Text>No jobs yet.</Text>
      ) : (
        <DataTable<Job, unknown>
          tableKey="backup-activity"
          data={state.history}
          columns={[
            {
              accessorKey: "time",
              header: ({ column }) => (
                <SortableHeader column={column} title="Time" />
              ),
              cell: ({ row }) => date(row.original.time),
            },
            {
              accessorKey: "actor",
              header: ({ column }) => (
                <SortableHeader column={column} title="Operator" />
              ),
              cell: ({ row }) => row.original.actor || "Unknown",
            },
            {
              accessorKey: "op",
              header: "Operation",
              cell: ({ row }) => operations[row.original.op] ?? row.original.op,
            },
            {
              accessorKey: "status",
              header: "Status",
              cell: ({ row }) => (
                <ResourceStatus status={row.original.status} />
              ),
            },
            {
              id: "details",
              header: "Details",
              cell: ({ row: { original: j } }) => {
                const point =
                  state.location === j.location &&
                  state.snapshots.find((s) => s.id === j.recovery);
                return (
                  <Stack gap={4} miw={230} maw={480}>
                    <SettingsSummary op={j.op} message={j.message} />
                    {j.snapshot && (
                      <Text size="sm">
                        Snapshot · {j.snapshot.slice(0, 12)}
                      </Text>
                    )}
                    {!!j.deleted_ids?.length && (
                      <details>
                        <summary>Snapshots ({j.deleted_ids.length})</summary>
                        {j.deleted_ids.map((id) => (
                          <Text key={id} size="sm" style={wrap}>
                            {id}
                          </Text>
                        ))}
                      </details>
                    )}
                    {j.recovery &&
                      (point ? (
                        <Button
                          size="xs"
                          variant="default"
                          disabled={busy}
                          onClick={() => pick(point)}
                          leftSection={<RotateCcw size={14} />}
                        >
                          Restore recovery point · {j.recovery.slice(0, 12)}
                        </Button>
                      ) : (
                        <Text size="sm">
                          Recovery point · {j.recovery.slice(0, 12)} · Connect
                          the original repository and refresh in Manage.
                        </Text>
                      ))}
                  </Stack>
                );
              },
            },
          ]}
        />
      )}
      <RestoreDialog
        state={state}
        act={act}
        busy={busy}
        selected={choice}
        close={() => pick(undefined)}
      />
    </Stack>
  );
}
export default function Backup() {
  useSetTitle("Backup");
  const user = useUser().data;
  const q = useQuery({
    queryKey: ["backup-status", user?._id?.$oid],
    queryFn: () => api<State>("status"),
    enabled: !!user?.admin,
    refetchInterval: (query) => (query.state.data?.busy ? 2500 : 15000),
    retry: false,
  });
  const [savedRevision, saved] = useState<string>();
  const [sending, send] = useState(false),
    [error, fail] = useState(""),
    [dialog, open] = useState("");
  const state = q.data;
  const busy = sending || !!state?.busy || !!q.error;
  const act: Action = async (op, input = {}) => {
    send(true);
    fail("");
    try {
      const response = await api<State>(op, {
        revision: state?.revision,
        ...input,
      });
      if (response.offline) throw new Error("Backup agent is offline.");
      if (op === "scope") saved(response.revision);
      open("");
      await q.refetch();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      send(false);
    }
  };
  const card = (title: string, value: ReactNode) => (
    <Paper withBorder p="sm">
      <Text size="sm">{title}</Text>
      <Text component="div" fw={500} style={wrap}>
        {value}
      </Text>
    </Paper>
  );
  return (
    <Page
      title="Backup"
      icon={ICONS.Backup}
      description="Protect local deployments and restore encrypted snapshots from Cloudflare R2 Standard."
    >
      <Stack>
        <Group justify="space-between">
          <Group gap="xs">
            <Button
              leftSection={<Cloud size={16} />}
              variant="default"
              disabled={busy || !state || state.offline}
              onClick={() => {
                fail("");
                open("connect");
              }}
            >
              Repository
            </Button>
            <Button
              leftSection={<ShieldCheck size={16} />}
              variant="default"
              disabled={busy || !state?.target?.bucket}
              onClick={() => act("check")}
            >
              Check integrity
            </Button>
          </Group>
          <Button
            disabled={
              busy || !state?.target?.bucket || !state?.projects?.length
            }
            onClick={() => open("run")}
            leftSection={<ICONS.Execution size={16} />}
          >
            Back up now
          </Button>
        </Group>
        <Text size="sm">
          Restic stores deduplicated chunks with adaptive Zstandard compression
          (v2), AES-256-CTR encryption and Poly1305-AES authentication before
          upload.
        </Text>
        {error && !dialog && <Alert color="red">{error}</Alert>}
        {q.error && <Alert color="red">{q.error.message}</Alert>}
        {q.isLoading && <Text>Checking backup agent…</Text>}
        {state?.offline && (
          <Alert title="Host agent required" color="orange">
            <Stack gap="xs">
              <Text size="sm">
                On the Docker host, install Restic 0.16.4+ and run the installer
                from the Deploy Monitor repository. No R2 keys are needed during
                installation.
              </Text>
              <Code block>
                sudo apt-get install restic curl{"\n"}sudo bash
                backup/install-ui.sh
              </Code>
              <Button
                variant="default"
                w="fit-content"
                onClick={() => q.refetch()}
              >
                Check again
              </Button>
            </Stack>
          </Alert>
        )}
        {state && !state.offline && (
          <>
            {state.job && (
              <Alert
                color={
                  state.job.status === "Failed"
                    ? "red"
                    : state.busy
                      ? "blue"
                      : "green"
                }
                title={
                  (operations[state.job.op] ?? state.job.op) +
                  " · " +
                  date(state.job.time)
                }
              >
                <Text style={wrap} size="sm">
                  {state.job.message}
                </Text>
              </Alert>
            )}
            <Tabs defaultValue="scope" keepMounted>
              <Tabs.List>
                <Tabs.Tab value="scope">Configure</Tabs.Tab>
                <Tabs.Tab value="snapshots">Manage</Tabs.Tab>
                <Tabs.Tab value="history">Activity</Tabs.Tab>
              </Tabs.List>
              <Tabs.Panel pt="md" value="scope">
                <Stack>
                  <SimpleGrid cols={{ base: 2, md: 4 }}>
                    {card(
                      "R2 Standard",
                      state.target.bucket
                        ? state.target.bucket + "/" + state.target.prefix
                        : "Not connected",
                    )}
                    {card("Saved projects", state.projects.length)}
                    {card(
                      "Next backup",
                      state.due
                        ? date(state.due)
                        : !state.hours
                          ? "Manual only"
                          : state.target.bucket
                            ? "Paused"
                            : "Waiting for repository",
                    )}
                    {card(
                      "Latest job",
                      state.job ? (
                        <ResourceStatus status={state.job.status} />
                      ) : (
                        "No jobs yet"
                      ),
                    )}
                  </SimpleGrid>
                  {!state.restic && (
                    <Alert color="red">
                      Install Restic on the Docker host.
                    </Alert>
                  )}
                  {!state.local_policy ? (
                    <Alert color="orange">
                      Update the host Backup Agent before changing repositories.
                      Older agents clear the saved policy when connecting.
                    </Alert>
                  ) : !state.target.bucket ? (
                    <Alert
                      title={
                        state.projects.length
                          ? "Policy saved on this host"
                          : "Set up your backup policy first"
                      }
                    >
                      Save the scope, schedule and retention without R2. Connect
                      a repository to run backups. Scheduled backups stay paused
                      until you review and save the policy with a destination.
                    </Alert>
                  ) : (
                    !!state.hours &&
                    !state.due && (
                      <Alert color="orange" title="Schedule paused">
                        Your saved policy is available. Confirm this destination
                        in Configure → Review and save to start backups every{" "}
                        {state.hours} hours.
                      </Alert>
                    )
                  )}
                  {savedRevision && savedRevision === state.revision && (
                    <Alert role="status" color="green">
                      Policy saved · {state.projects.length} projects ·{" "}
                      {state.source_ids?.length} sources
                    </Alert>
                  )}
                  <Scope
                    key={JSON.stringify([
                      state.projects,
                      state.source_ids,
                      state.keep,
                      state.hours,
                      state.location,
                    ])}
                    state={state}
                    act={act}
                    busy={busy}
                  />
                  <Guide />
                </Stack>
              </Tabs.Panel>
              <Tabs.Panel pt="md" value="snapshots">
                <Manage
                  key={state.revision}
                  state={state}
                  act={act}
                  busy={busy}
                />
              </Tabs.Panel>
              <Tabs.Panel pt="md" value="history">
                <Activity
                  key={state.revision}
                  state={state}
                  busy={busy}
                  act={act}
                />
              </Tabs.Panel>
            </Tabs>
            <Modal
              opened={dialog === "connect"}
              onClose={() => open("")}
              centered
              size="lg"
              title="Restic repository · Cloudflare R2 Standard"
            >
              <Stack>
                {error && <Alert color="red">{error}</Alert>}
                {dialog === "connect" && (
                  <Connection
                    supported={!!state.connection_test && !!state.local_policy}
                    target={state.target}
                    act={act}
                    busy={busy}
                  />
                )}
              </Stack>
            </Modal>
            <Modal
              opened={dialog === "run"}
              onClose={() => open("")}
              title="Back up saved scope"
              centered
            >
              <Stack>
                <Text style={wrap}>
                  Upload to {state.target.bucket}/{state.target.prefix} ·{" "}
                  {state.projects.join(", ")}
                </Text>
                <Text size="sm">
                  {state.source_ids &&
                    `${state.source_ids.length} saved sources. `}
                  Uses the saved policy only. Unsaved checkboxes will not change
                  this run.{" "}
                  {state.armed &&
                    "Storage budget cleanup can expire older snapshots after this backup."}
                </Text>
                {error && <Alert color="red">{error}</Alert>}
                <Group justify="end">
                  <Button variant="default" onClick={() => open("")}>
                    Cancel
                  </Button>
                  <Button disabled={busy} onClick={() => act("run")}>
                    Back up now
                  </Button>
                </Group>
              </Stack>
            </Modal>
          </>
        )}
      </Stack>
    </Page>
  );
}
