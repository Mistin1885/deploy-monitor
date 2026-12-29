import { ResourceStatus, volumeColors } from "@/components/resource-status";
import { detect } from "@/resources/stack/persistence";
import { useState, Fragment, type ReactNode } from "react";
import {
  Button,
  Stack,
  Group,
  Text,
  Table,
  TextInput,
  Alert,
  Modal,
  Select,
  MultiSelect,
  Badge,
  Checkbox,
  Menu,
  ActionIcon,
  Code,
  CopyButton,
  SimpleGrid,
  Paper,
  Autocomplete,
} from "@mantine/core";
import { ChevronRight, ChevronDown, Ellipsis, Copy, Check } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Page, Section } from "mogh_ui";
import { ICONS } from "@/lib/icons";
import { access } from "@/components/permissions/access-api";
import { useExecute, usePermissions, useRead, useSetTitle } from "@/lib/hooks";
import { useStorageCheck } from "@/resources/stack/volume-check";
import type { SourceMount } from "@/resources/stack/persistence";
import ResourceLink from "@/resources/link";

type Item = { name: string; id: string };
type Meta = {
  active: boolean;
  admin: boolean;
  write: boolean;
  servers: (Item & { attach: boolean })[];
  groups: (Item & { write: boolean; own_write: boolean; admins: boolean })[];
};
type Mapping = {
  stack: string;
  service: string;
  target: string;
  readonly: boolean;
  host_env: string;
  app_env: string;
  replace: string;
};
type Volume = Item & {
  attachable: boolean;
  description: string;
  source: string;
  path: string;
  kind: string;
  sharing: string;
  status: string;
  active: boolean;
  referenced: boolean;
  size?: number;
  groups?: string[];
  owner_group_id?: string;
  created: number;
  write: boolean;
  execute: boolean;
  mounts: {
    name: string;
    mapping: Mapping;
    write: boolean;
    running: boolean;
  }[];
  live: (Mapping & { name?: string; running: boolean })[];
  history?: {
    action: string;
    at: number;
    deployment?: string;
    repo?: string;
  }[];
};
type Data = {
  rows: Volume[];
  locations: Record<string, string>;
  projects: Item[];
  candidates: string[];
};
const options = (items: Item[] = []) =>
  items.map((i) => ({ label: i.name, value: i.id }));
const api = <T,>(body: unknown) => access<T>("storage", body);
const types = [
  { value: "bind", label: "Directory" },
  { value: "volume", label: "Docker Volume" },
];
const titles: Record<string, string> = {
  create: "New Volume",
  edit: "Edit volume",
  attach: "Attach volume",
  detach: "Detach volume",
  import: "Import existing",
  location: "Add storage location",
  unregister: "Unregister",
  scan: "Scan server",
  refresh: "Refresh usage",
};
function size(bytes?: number) {
  if (bytes == null) return "—";
  const n = Math.min(
    4,
    Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)),
  );
  return (
    (bytes / 1024 ** n).toFixed(1) + " " + ["B", "KB", "MB", "GB", "TB"][n]
  );
}
function PathLabel({ path }: { path: string }) {
  return (
    <Group gap={4}>
      <Code style={{ overflowWrap: "anywhere" }}>{path}</Code>
      <CopyButton value={path}>
        {({ copied, copy }) => (
          <ActionIcon variant="subtle" aria-label="Copy path" onClick={copy}>
            {copied ? <Check size={15} /> : <Copy size={15} />}
          </ActionIcon>
        )}
      </CopyButton>
    </Group>
  );
}
export default function Volumes() {
  useSetTitle("Volumes");
  const meta = useMeta();
  const [choice, choose] = useState("");
  const server = choice || meta.data?.servers[0]?.id || "";
  return (
    <Page
      title="Volumes"
      icon={ICONS.Volume}
      description="Manage volumes and attach them to deployments."
    >
      <Stack>
        <Select
          w={280}
          label="Server"
          data={options(meta.data?.servers)}
          value={server}
          allowDeselect={false}
          onChange={(v) => choose(v || "")}
        />
        {meta.error && <Alert color="red">{meta.error.message}</Alert>}
        {meta.data &&
          (server ? (
            <Manager key={server} server={server} meta={meta.data} />
          ) : (
            <Text>
              No available server. Ask an administrator for server access.
            </Text>
          ))}
      </Stack>
    </Page>
  );
}
function useMeta() {
  return useQuery({
    queryKey: ["storage", "servers"],
    queryFn: () => api<Meta>({ op: "servers" }),
    retry: false,
  });
}
export function DeploymentVolumes({
  id,
  titleOther,
}: {
  id: string;
  titleOther: ReactNode;
}) {
  const { source, server, check, stack } = useStorageCheck(id);
  const meta = useMeta();
  const { canWrite } = usePermissions({ type: "Stack", id });
  return (
    <Section titleOther={titleOther}>
      <Stack>
        <Group justify="space-between">
          <Text fw={600}>Deployment storage</Text>
          <Button variant="default" onClick={() => check.refetch()}>
            Check mounts
          </Button>
        </Group>
        {check.data?.mounts.map((m, n) => (
          <Group key={n}>
            <Badge color={m.running ? "green" : "gray"}>
              {m.running ? "Running" : "Stopped"}
            </Badge>
            <Text>{m.service}</Text>
            <Code>{m.target}</Code>
            <Text>{m.readonly ? "Read only" : "Read / Write"}</Text>
          </Group>
        ))}
        {meta.error && <Alert color="red">{meta.error.message}</Alert>}
        {!server ? (
          <Text>Select a server and save your configuration first.</Text>
        ) : (
          meta.data && (
            <Manager
              key={server}
              server={server}
              meta={meta.data}
              stack={id}
              repo={stack?.config?.repo}
              services={[
                ...new Set([
                  ...source.services,
                  ...(stack?.info?.latest_services ?? []).map(
                    (s) => s.service_name,
                  ),
                  ...(stack?.info?.deployed_services ?? []).map(
                    (s) => s.service_name,
                  ),
                ]),
              ]}
              detected={source.mounts}
              write={canWrite}
            />
          )
        )}
      </Stack>
    </Section>
  );
}
function Manager({
  server,
  meta,
  stack = "",
  repo,
  services = [],
  detected = [],
  write = true,
}: {
  server: string;
  meta: Meta;
  stack?: string;
  repo?: string;
  services?: string[];
  detected?: SourceMount[];
  write?: boolean;
}) {
  const client = useQueryClient();
  const list = useQuery({
    queryKey: ["storage", "list", server, stack],
    queryFn: () => api<Data>({ op: "list", server, stack }),
    refetchInterval: 20000,
    retry: false,
  });
  const { mutateAsync: deploy } = useExecute("DeployStack");
  const [search, setSearch] = useState(""),
    [status, setStatus] = useState<string | null>(null),
    [type, setType] = useState<string | null>(null);
  const [expanded, expand] = useState<string[]>([]);
  const [op, setOp] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [notice, notify] = useState("");
  const owners = meta.groups.filter((g) => meta.admin || g.own_write);
  const ownerName = (v: Volume) =>
    meta.groups.find((g) => g.id === v.owner_group_id)?.name ??
    (meta.active ? "Restricted group" : "Admins");
  const blank = {
    id: "",
    name: "",
    description: "",
    kind: "bind",
    source: "",
    location: "Default Storage",
    owner_group_id: meta.active
      ? ((meta.admin
          ? owners.find((g) => g.admins)?.id
          : owners.length === 1
            ? owners[0].id
            : "") ?? "")
      : "",
    groups: [] as string[],
    sharing: "Exclusive",
    confirmation: "",
    stack,
    mount: {
      stack,
      service: services.length === 1 ? services[0] : "",
      target: "",
      host_env: "",
      app_env: "",
      readonly: false,
      replace: "",
    },
  };
  const [form, set] = useState(blank);
  const targetStack = useRead(
    "GetStack",
    { stack: form.stack },
    { enabled: op === "attach" && !!form.stack && !stack },
  ).data;
  const targetSource = detect(
    [
      targetStack?.config?.file_contents ?? "",
      ...(targetStack?.info?.remote_contents ?? [])
        .filter((f) => /\.ya?ml$/i.test(f.path))
        .map((f) => f.contents),
    ].filter(Boolean),
  );
  const serviceOptions = stack
    ? services
    : [
        ...new Set([
          ...targetSource.services,
          ...(targetStack?.info?.latest_services ?? []).map(
            (s) => s.service_name,
          ),
          ...(targetStack?.info?.deployed_services ?? []).map(
            (s) => s.service_name,
          ),
        ]),
      ];
  const data = list.data,
    rows = data?.rows ?? [],
    selected = rows.find((v) => v.id === form.id);
  const m = form.mount,
    change = (delta: Partial<Mapping>) =>
      set({ ...form, mount: { ...m, ...delta } });
  const scan = useQuery({
    queryKey: ["storage", "scan", server],
    enabled: op === "scan" || op === "import",
    queryFn: () => api<Data>({ op: "scan", server }),
    retry: false,
  });
  const canWrite = meta.write && write && !list.isError;
  const visible = rows.filter(
    (v) =>
      (!stack || v.mounts.some((x) => x.mapping.stack === stack)) &&
      (!type || v.kind === type) &&
      (!status || v.status === status) &&
      [
        v.name,
        ownerName(v),
        v.path,
        v.description,
        ...v.mounts.map((x) => x.name),
      ]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  function open(action: string, v?: Volume, mapping?: Mapping, source = "") {
    setError("");
    notify("");
    setOp(action);
    set({
      ...blank,
      ...(v
        ? {
            id: v.id,
            name: v.name,
            description: v.description,
            kind: v.kind,
            owner_group_id:
              meta.admin && meta.active ? (v.owner_group_id ?? "") : "",
            groups: (v.groups ?? []).filter((id) => id !== v.owner_group_id),
            sharing: v.sharing,
          }
        : {
            source,
            kind: source && !source.startsWith("/") ? "volume" : "bind",
          }),
      stack: mapping?.stack || stack,
      mount: mapping ?? {
        ...blank.mount,
        readonly: v?.sharing === "Read only",
      },
    });
  }
  const needsName =
    ["detach", "unregister"].includes(op) ||
    (op === "attach" && !!m.replace) ||
    (op === "edit" && meta.admin);
  async function submit(run = false) {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ id?: string }>({ ...form, op, server });
      await client.invalidateQueries({ queryKey: ["storage"] });
      if (result.id && stack) {
        set({
          ...blank,
          id: result.id,
          mount: { ...m, readonly: form.sharing === "Read only" },
        });
        setOp("attach");
        notify("Volume registered. Review the mount before saving.");
        return;
      }
      setOp("");
      notify(
        ["attach", "detach"].includes(op)
          ? "Mapping saved. Deploy to apply changes."
          : "Saved.",
      );
      if (run) {
        try {
          await deploy({ stack: form.stack, services: [] });
          notify("Deployment requested. Check Updates and verify the mount.");
        } catch {
          notify("Mapping saved. Deployment request failed. Check Updates.");
        }
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const previous = rows.filter(
    (v) =>
      repo &&
      v.status === "Available" &&
      v.history?.some((h) => h.repo === repo),
  );
  const counts = ["In Use", "Available", "Issues"];
  return (
    <Stack>
      {list.isError && (
        <Alert color="red" title="Unknown • server inspection unavailable">
          {list.error.message} Cached values may be stale.
        </Alert>
      )}
      {notice && (
        <Alert onClose={() => notify("")} withCloseButton>
          {notice}
        </Alert>
      )}
      {!meta.admin && (
        <Alert title="Managed storage required">
          Attach a directory in Volumes for every persistent Compose mount
          before deploying. Use the same service and container path. Existing
          data is not moved automatically.
        </Alert>
      )}
      {previous.length > 0 && (
        <Alert title="Previous volumes found">
          Review before reattaching: {previous.map((v) => v.name).join(", ")}
        </Alert>
      )}
      {!stack && (
        <SimpleGrid cols={{ base: 2, sm: 4 }}>
          {["Total volumes", ...counts].map((label, n) => (
            <Paper withBorder p="sm" key={label}>
              <Text size="sm">{label}</Text>
              <Text size="xl" fw={600}>
                {list.isError || !data
                  ? "—"
                  : n === 0
                    ? rows.length
                    : rows.filter((v) =>
                        n === 3
                          ? ["Missing", "Conflict"].includes(v.status)
                          : n === 1
                            ? v.active
                            : v.status === label,
                      ).length}
              </Text>
            </Paper>
          ))}
        </SimpleGrid>
      )}
      {stack &&
        detected.map((d, k) => (
          <Group key={k}>
            <Badge variant="outline">Compose</Badge>
            <Text>{d.service}</Text>
            <Code>
              {d.source} → {d.target}
            </Code>
            <Text>{d.readonly ? "RO" : "RW"}</Text>
            {canWrite && (
              <Button
                variant="subtle"
                size="xs"
                onClick={() =>
                  open("attach", undefined, {
                    ...blank.mount,
                    service: d.service,
                    target: d.target,
                    readonly: d.readonly,
                    host_env: d.host_env,
                  })
                }
              >
                Map volume
              </Button>
            )}
          </Group>
        ))}
      <Group justify="space-between">
        <Group gap="xs">
          {canWrite && (
            <>
              <Button onClick={() => open(stack ? "attach" : "create")}>
                {stack ? "Attach volume" : "New Volume"}
              </Button>
              {meta.admin && (
                <>
                  <Button variant="default" onClick={() => open("import")}>
                    Import existing
                  </Button>
                  {!stack && (
                    <>
                      <Button variant="default" onClick={() => open("scan")}>
                        Scan
                      </Button>
                      <Button
                        variant="default"
                        onClick={() => open("location")}
                      >
                        Storage locations
                      </Button>
                    </>
                  )}
                </>
              )}
            </>
          )}
          <Button
            variant="subtle"
            loading={list.isFetching}
            onClick={() => list.refetch()}
          >
            Refresh
          </Button>
        </Group>
        {!stack && (
          <Group gap="xs">
            <TextInput
              placeholder="Search volumes…"
              value={search}
              onChange={(e) => setSearch(e.currentTarget.value)}
            />
            <Select
              w={140}
              placeholder="All statuses"
              clearable
              data={Object.keys(volumeColors)}
              value={status}
              onChange={setStatus}
            />
            <Select
              w={165}
              placeholder="All types"
              clearable
              data={types}
              value={type}
              onChange={setType}
            />
          </Group>
        )}
      </Group>
      <Table.ScrollContainer minWidth={885}>
        <Table verticalSpacing="sm">
          <Table.Thead>
            <Table.Tr>
              {[
                "Name",
                "Owner Group",
                "Type",
                "Size",
                "Deployments",
                "Status",
                "Actions",
              ].map((h) => (
                <Table.Th key={h}>{h}</Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {visible.map((v) => {
              const show = expanded.includes(v.id) || !!stack;
              const mounts = v.mounts.filter(
                (x) => !stack || x.mapping.stack === stack,
              );
              return (
                <Fragment key={v.id}>
                  <Table.Tr>
                    <Table.Td>
                      <Group gap="xs" wrap="nowrap">
                        {!stack && (
                          <ActionIcon
                            aria-label="Toggle details"
                            variant="subtle"
                            onClick={() =>
                              expand(
                                show
                                  ? expanded.filter((x) => x !== v.id)
                                  : [...expanded, v.id],
                              )
                            }
                          >
                            {show ? (
                              <ChevronDown size={16} />
                            ) : (
                              <ChevronRight size={16} />
                            )}
                          </ActionIcon>
                        )}
                        <Text title={v.name} truncate maw={210}>
                          {v.name}
                        </Text>
                      </Group>
                    </Table.Td>
                    <Table.Td>{ownerName(v)}</Table.Td>
                    <Table.Td>
                      {v.kind === "bind" ? "Directory" : "Docker Volume"}
                    </Table.Td>
                    <Table.Td style={{ whiteSpace: "nowrap" }}>
                      {size(v.size)}
                    </Table.Td>
                    <Table.Td>
                      {[
                        ...new Set([
                          ...mounts.map((x) => x.mapping.stack),
                          ...v.live.map((x) => x.stack).filter(Boolean),
                        ]),
                      ].map((id) => (
                        <ResourceLink key={id} type="Stack" id={id} />
                      ))}
                      {!mounts.length &&
                        !v.live.some((x) => x.stack) &&
                        (v.referenced ? "External / restricted" : "—")}
                    </Table.Td>
                    <Table.Td>
                      <ResourceStatus
                        status={list.isError ? "Unknown" : v.status}
                      />
                    </Table.Td>
                    <Table.Td>
                      <Menu position="bottom-end">
                        <Menu.Target>
                          <ActionIcon
                            aria-label="Volume actions"
                            variant="subtle"
                          >
                            <Ellipsis size={18} />
                          </ActionIcon>
                        </Menu.Target>
                        <Menu.Dropdown>
                          <Menu.Item
                            onClick={() => expand([...expanded, v.id])}
                          >
                            Inspect & history
                          </Menu.Item>
                          {v.execute && (
                            <Menu.Item onClick={() => open("refresh", v)}>
                              Refresh usage
                            </Menu.Item>
                          )}
                          {v.write && canWrite && (
                            <>
                              <Menu.Item onClick={() => open("edit", v)}>
                                Edit
                              </Menu.Item>
                              <Menu.Item
                                disabled={!v.attachable}
                                onClick={() => open("attach", v)}
                              >
                                Attach
                              </Menu.Item>
                              {meta.admin && (
                                <Menu.Item
                                  disabled={v.referenced}
                                  color="red"
                                  onClick={() => open("unregister", v)}
                                >
                                  Unregister
                                </Menu.Item>
                              )}
                            </>
                          )}
                        </Menu.Dropdown>
                      </Menu>
                    </Table.Td>
                  </Table.Tr>
                  {show && (
                    <Table.Tr>
                      <Table.Td colSpan={7}>
                        <Stack gap="xs" pl="sm">
                          <Group>
                            <Text fw={500}>{v.name}</Text>
                            <Badge variant="outline">{v.sharing}</Badge>
                            <Text size="sm">{v.description}</Text>
                          </Group>
                          <PathLabel path={v.path || v.source} />
                          {v.kind === "volume" && <PathLabel path={v.source} />}
                          {mounts.map(({ mapping: a, write, running }, k) => (
                            <Group key={k}>
                              <Badge
                                variant="light"
                                color={running ? "green" : "gray"}
                              >
                                Managed
                              </Badge>
                              <ResourceLink type="Stack" id={a.stack} />
                              <Text>{a.service}</Text>
                              <Code>{a.target}</Code>
                              <Text>
                                {a.readonly ? "RO" : "RW"}{" "}
                                {[a.host_env, a.app_env]
                                  .filter(Boolean)
                                  .join(", ")}
                              </Text>
                              {write && v.write && canWrite && (
                                <Button
                                  size="xs"
                                  variant="subtle"
                                  color="red"
                                  onClick={() => open("detach", v, a)}
                                >
                                  Detach
                                </Button>
                              )}
                            </Group>
                          ))}
                          {v.live.map((l, k) => (
                            <Group key={k}>
                              <Badge color={l.running ? "green" : "gray"}>
                                {l.running ? "Running" : "Stopped"}
                              </Badge>
                              <Text>
                                {l.name || "External / restricted"} ·{" "}
                                {l.service}
                              </Text>
                              <Code>{l.target}</Code>
                              <Text>{l.readonly ? "RO" : "RW"}</Text>
                            </Group>
                          ))}
                          <Text size="sm">
                            Created {new Date(v.created).toLocaleString()}{" "}
                            {v.groups?.length ? " · Shared with " : ""}
                            {v.groups
                              ?.map(
                                (id) =>
                                  meta.groups.find((g) => g.id === id)?.name,
                              )
                              .join(", ")}
                          </Text>
                          {v.history && (
                            <details>
                              <summary>History</summary>
                              {v.history.map((h, k) => (
                                <Text key={k} size="sm">
                                  {new Date(h.at).toLocaleString()} · {h.action}{" "}
                                  {h.deployment}
                                </Text>
                              ))}
                            </details>
                          )}
                        </Stack>
                      </Table.Td>
                    </Table.Tr>
                  )}
                </Fragment>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {!visible.length && !list.isFetching && !list.isError && (
        <Text>
          {stack
            ? "No managed volumes attached."
            : "No volumes match this view."}
        </Text>
      )}
      <Modal
        opened={!!op}
        title={titles[op]}
        onClose={() => !busy && setOp("")}
        size="lg"
      >
        <Stack gap="sm">
          {error && <Alert color="red">{error}</Alert>}
          {["scan", "import"].includes(op) && scan.error && (
            <Alert color="red">{scan.error.message}</Alert>
          )}
          {op === "scan" && (
            <>
              {scan.isFetching
                ? "Scanning…"
                : !scan.data?.candidates.length
                  ? "No unmanaged sources found."
                  : ""}
              {scan.data?.candidates.map((s) => (
                <Group key={s} justify="space-between">
                  <Code>{s}</Code>
                  <Button
                    size="xs"
                    onClick={() => open("import", undefined, undefined, s)}
                  >
                    Register
                  </Button>
                </Group>
              ))}
            </>
          )}
          {op === "location" && (
            <>
              {Object.entries(data?.locations ?? {}).map(([name, path]) => (
                <Group key={name}>
                  <Text>{name}</Text>
                  <PathLabel path={path} />
                </Group>
              ))}
              <TextInput
                label="Existing directory"
                placeholder="/data/ssd/volumes"
                value={form.source}
                onChange={(e) =>
                  set({ ...form, source: e.currentTarget.value })
                }
              />
            </>
          )}
          {["create", "edit", "import", "location"].includes(op) && (
            <TextInput
              label="Name"
              value={form.name}
              onChange={(e) => set({ ...form, name: e.currentTarget.value })}
            />
          )}
          {meta.admin && ["create", "import"].includes(op) && (
            <Select
              label="Storage type"
              allowDeselect={false}
              value={form.kind}
              data={types}
              onChange={(v) => set({ ...form, kind: v || "bind", source: "" })}
            />
          )}
          {op === "import" && (
            <>
              <Autocomplete
                label="Existing host path or Docker volume name"
                value={form.source}
                data={
                  scan.data?.candidates.filter(
                    (s) => s.startsWith("/") === (form.kind === "bind"),
                  ) || []
                }
                onChange={(source) => set({ ...form, source })}
              />
              <Alert color="orange">
                Registration keeps files and ownership unchanged. Verify
                database versions and backups before reuse.
              </Alert>
            </>
          )}
          {op === "create" && form.kind === "bind" && (
            <>
              <Select
                label="Storage location"
                disabled={!meta.admin}
                data={Object.keys(data?.locations ?? {})}
                allowDeselect={false}
                value={form.location}
                onChange={(v) => v && set({ ...form, location: v })}
              />
              <Code>
                {data?.locations[form.location]}/{form.name}
              </Code>
            </>
          )}
          {["create", "import", "edit"].includes(op) && (
            <>
              <TextInput
                label="Description"
                value={form.description}
                onChange={(e) =>
                  set({ ...form, description: e.currentTarget.value })
                }
              />
              {meta.active && (meta.admin || op !== "edit") && (
                <Select
                  label="Owner Group"
                  required
                  searchable
                  allowDeselect={false}
                  data={options(owners)}
                  placeholder="Select a group"
                  value={form.owner_group_id || null}
                  onChange={(id) =>
                    id &&
                    set({
                      ...form,
                      owner_group_id: id,
                      groups: form.groups.filter((g) => g !== id),
                      confirmation: "",
                    })
                  }
                  description={
                    op === "edit"
                      ? "Changing ownership keeps existing mounts and explicit shares."
                      : undefined
                  }
                />
              )}
              {meta.active && meta.admin && (
                <MultiSelect
                  label="Shared groups"
                  placeholder="Optional"
                  data={options(
                    meta.groups.filter(
                      (g) => !g.admins && g.id !== form.owner_group_id,
                    ),
                  )}
                  value={form.groups}
                  onChange={(groups) =>
                    set({ ...form, groups, confirmation: "" })
                  }
                />
              )}
              <Select
                label="Sharing"
                description="Keep database storage exclusive."
                value={form.sharing}
                allowDeselect={false}
                data={["Exclusive", "Read only", "Read / Write"]}
                onChange={(v) => v && set({ ...form, sharing: v })}
              />
            </>
          )}
          {op === "attach" && (
            <>
              <Select
                searchable
                label="Deployment"
                disabled={!!stack}
                data={options(data?.projects)}
                value={form.stack}
                onChange={(v) =>
                  set({
                    ...form,
                    stack: v || "",
                    mount: { ...blank.mount, readonly: m.readonly },
                  })
                }
              />
              <Autocomplete
                label="Service"
                data={serviceOptions}
                value={m.service}
                onChange={(service) => change({ service })}
              />
              <Select
                label="Volume"
                searchable
                data={options(
                  rows.filter(
                    (v) => v.write && v.attachable && v.status !== "Missing",
                  ),
                )}
                value={form.id}
                onChange={(id) =>
                  set({
                    ...form,
                    id: id || "",
                    confirmation: "",
                    mount: {
                      ...m,
                      host_env:
                        rows.find((v) => v.id === id)?.kind === "volume"
                          ? ""
                          : m.host_env,
                      readonly:
                        rows.find((v) => v.id === id)?.sharing ===
                          "Read only" || m.readonly,
                    },
                  })
                }
              />
              {stack && (
                <Group>
                  <Button
                    size="xs"
                    variant="subtle"
                    onClick={() => {
                      set({ ...blank, mount: m });
                      setOp("create");
                    }}
                  >
                    Create new volume
                  </Button>
                  {meta.admin && (
                    <Button
                      size="xs"
                      variant="subtle"
                      onClick={() => {
                        set({ ...blank, mount: m });
                        setOp("import");
                      }}
                    >
                      Import existing
                    </Button>
                  )}
                </Group>
              )}
              <Autocomplete
                label="Container directory"
                placeholder="/app/data"
                value={m.target}
                data={[
                  ...new Set(
                    (stack ? detected : targetSource.mounts)
                      .filter((d) => d.service === m.service)
                      .map((d) => d.target),
                  ),
                ]}
                onChange={(target) => change({ target })}
              />
              <Checkbox
                label="Read only"
                checked={m.readonly}
                disabled={selected?.sharing === "Read only"}
                onChange={(e) => change({ readonly: e.currentTarget.checked })}
              />
              {selected && (
                <Code>
                  {selected.source} → {m.target}
                </Code>
              )}
              <details open={!!m.host_env || !!m.app_env || !!m.replace}>
                <summary>Environment variables & replacement</summary>
                {selected?.kind === "bind" && (
                  <TextInput
                    label="Compose host path variable"
                    placeholder="FLOW_PGDATA"
                    value={m.host_env}
                    onChange={(e) =>
                      change({ host_env: e.currentTarget.value })
                    }
                  />
                )}
                <TextInput
                  label="Application container path variable"
                  placeholder="DATA_DIR"
                  value={m.app_env}
                  onChange={(e) => change({ app_env: e.currentTarget.value })}
                />
                <TextInput
                  label="Replace this exact existing Compose source"
                  description="Leave blank to reject conflicting mounts."
                  value={m.replace}
                  onChange={(e) => change({ replace: e.currentTarget.value })}
                />
              </details>
              <Alert color="orange">
                Mounting hides existing container files. Back up and migrate
                data before deploying. Confirm the application can write here.
              </Alert>
            </>
          )}
          {["refresh", "detach", "unregister"].includes(op) && selected && (
            <>
              <Text fw={600}>{selected.name}</Text>
              <PathLabel path={selected.source} />
              {op === "detach" && (
                <Alert color="orange">
                  {m.service} · {m.target}. The original Compose settings apply
                  after deployment. Files are retained.
                </Alert>
              )}
              {op === "unregister" && (
                <Alert color="orange">
                  Only the registry entry is removed. Files remain on the
                  server.
                </Alert>
              )}
            </>
          )}
          {needsName && (
            <TextInput
              label={"Type " + selected?.name + " to confirm"}
              value={form.confirmation}
              onChange={(e) =>
                set({ ...form, confirmation: e.currentTarget.value })
              }
            />
          )}
          <Group justify="flex-end">
            <Button variant="default" disabled={busy} onClick={() => setOp("")}>
              Cancel
            </Button>
            {op !== "scan" && (
              <Button
                loading={busy}
                disabled={
                  (meta.active &&
                    (op === "create" ||
                      op === "import" ||
                      (op === "edit" && meta.admin)) &&
                    !owners.some((g) => g.id === form.owner_group_id)) ||
                  (needsName && form.confirmation !== selected?.name) ||
                  (op === "attach" &&
                    (!selected?.attachable ||
                      !form.stack ||
                      !m.service ||
                      !m.target))
                }
                onClick={() => submit()}
              >
                {["attach", "edit"].includes(op) ? "Save" : titles[op]}
              </Button>
            )}
            {["attach", "detach"].includes(op) && (
              <Button
                loading={busy}
                disabled={
                  !selected ||
                  !form.stack ||
                  !m.service ||
                  !m.target ||
                  (needsName && form.confirmation !== selected?.name)
                }
                onClick={() => submit(true)}
              >
                Save & Deploy
              </Button>
            )}
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
