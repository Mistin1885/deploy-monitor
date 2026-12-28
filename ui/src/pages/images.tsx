import type { RowSelectionState } from "@tanstack/react-table";
import { useState } from "react";
import {
  ActionIcon,
  Alert,
  Button,
  Divider,
  Group,
  Menu,
  Modal,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
} from "@mantine/core";
import {
  ArrowDownToLine,
  Ellipsis,
  Layers,
  RefreshCw,
  ScanSearch,
  Tag,
  Trash2,
} from "lucide-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { DataTable, Page, SortableHeader, fmtSizeBytes } from "mogh_ui";
import { ICONS } from "@/lib/icons";
import { useRead, useSetTitle } from "@/lib/hooks";
import { access } from "@/components/permissions/access-api";
import { ExecuteMenu } from "@/components/execute-menu";
import { ResourceStatus } from "@/components/resource-status";
import ResourceLink from "@/resources/link";
import {
  canDelete,
  displayTag,
  imageStatus,
  validTargets,
  visibleImages,
  type ImageRow as Row,
} from "./image-policy";

type Server = {
  id: string;
  name: string;
  tag: boolean;
  delete: boolean;
  pull: boolean;
};
type Inventory = { rows: Row[]; candidates: string[]; blocked: boolean };
type Operation = "tag" | "delete" | "prune" | "pull" | "inspect" | "layers";
type Action = { op: Operation; rows: Row[]; candidates: string[] };
const created = (r: Row) => new Date(r.created * 1000).toLocaleString();
const name = (r: Row) =>
  displayTag(r.tags[0] ?? "") ||
  "Untagged · " + fmtSizeBytes(r.size) + " · " + created(r);
const wrap = { whiteSpace: "normal", overflowWrap: "anywhere" } as const;
const titles = {
  tag: "Re-tag",
  delete: "Delete",
  prune: "Prune dangling images",
  pull: "Pull image",
  inspect: "Inspect",
  layers: "Layer history",
};
const clean = (s: string) =>
  s
    .replace(/(?:sha256:)?[0-9a-f]{64}/gi, "image")
    .replace(/sha256:[0-9a-f]+/gi, "image");
export default function Images() {
  useSetTitle("Images");
  const [choice, choose] = useState("");
  const servers = useQuery({
    queryKey: ["image-servers"],
    queryFn: () => access<Server[]>("images", { op: "servers" }),
    refetchInterval: 15000,
  });
  const selected =
    servers.data?.find((s) => s.id === choice) ?? servers.data?.[0];
  return (
    <Page
      title="Images"
      icon={ICONS.Image}
      description="Manage Docker images and see which deployments use them."
    >
      <Stack>
        <Select
          label="Server"
          w="100%"
          maw={280}
          data={
            servers.data?.map((s) => ({ value: s.id, label: s.name })) ?? []
          }
          value={selected?.id ?? null}
          onChange={(v) => choose(v || "")}
          allowDeselect={false}
        />
        {servers.error ? (
          <Alert color="red">{servers.error.message}</Alert>
        ) : selected ? (
          <Manager key={selected.id} host={selected} />
        ) : (
          <Text>
            {servers.isPending ? "Loading servers…" : "No readable servers."}
          </Text>
        )}
      </Stack>
    </Page>
  );
}

function Details({
  server,
  row,
  layers,
}: {
  server: string;
  row: Row;
  layers: boolean;
}) {
  const args = { server, image: row.id };
  const inspect = useRead("InspectImage", args, { enabled: !layers });
  const history = useRead("ListImageHistory", args, { enabled: layers });
  const query = layers ? history : inspect;
  const image = inspect.data;
  return (
    <Paper withBorder p="md" style={{ minWidth: 0 }}>
      <Stack gap="xs">
        <Text fw={600} style={wrap}>
          {name(row)}
        </Text>
        {query.isPending ? (
          <Text>Loading…</Text>
        ) : query.isError ? (
          <Alert color="red">
            Could not load image details. Refresh and retry.
          </Alert>
        ) : layers ? (
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Step</Table.Th>
                <Table.Th>Size</Table.Th>
                <Table.Th>Created</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {history.data?.map((entry, i) => (
                <Table.Tr key={i}>
                  <Table.Td>
                    {entry.CreatedBy.match(
                      /(?:#\(nop\)\s*|^)(ADD|COPY|RUN|ENV|LABEL|WORKDIR|CMD|EXPOSE|USER|ENTRYPOINT|VOLUME|ARG)\b/i,
                    )?.[1]?.toUpperCase() ||
                      "Layer " + (history.data.length - i)}
                  </Table.Td>
                  <Table.Td>{fmtSizeBytes(entry.Size)}</Table.Td>
                  <Table.Td>
                    {new Date(entry.Created * 1000).toLocaleString()}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        ) : (
          image && (
            <Table>
              <Table.Tbody>
                {Object.entries({
                  Platform: [image.Os, image.Architecture, image.Variant]
                    .filter(Boolean)
                    .join("/"),
                  Size: fmtSizeBytes(row.size),
                  Created: created(row),
                  Layers: image.RootFS?.Layers?.length,
                  "Working directory": image.Config?.WorkingDir,
                  User: image.Config?.User || "Default",
                  "Exposed ports": image.Config?.ExposedPorts?.join(", "),
                  Volumes: image.Config?.Volumes?.join(", "),
                  Tags: row.tags.map(displayTag).join(", "),
                }).map(([key, value]) => (
                  <Table.Tr key={key}>
                    <Table.Th>{key}</Table.Th>
                    <Table.Td style={wrap}>
                      {clean(String(value ?? "—"))}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )
        )}
      </Stack>
    </Paper>
  );
}

function Manager({ host }: { host: Server }) {
  const server = host.id;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<string | null>(null);
  const selection = useState<RowSelectionState>({});
  const [checked, setChecked] = selection;
  const [action, setAction] = useState<Action>();
  const [tags, setTags] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ text: string; errors: string[] }>();
  const [progress, setProgress] = useState(0);
  const query = useQuery({
    queryKey: ["managed-images", server],
    queryFn: () => access<Inventory>("images", { op: "list", server }),
    refetchInterval: action ? false : 30000,
  });
  const data = query.data;
  const rows = visibleImages(data?.rows ?? [], search, filter);
  const selected = rows.filter((r) => checked[r.id]);
  const count = data?.candidates.length ?? 0;
  const mutation = useMutation({
    mutationFn: async (a: Action) => {
      const errors: string[] = [];
      const failed: RowSelectionState = {};
      if (a.op === "prune" || a.op === "pull") {
        await access(
          "images",
          a.op === "prune"
            ? { server, op: a.op, candidates: a.candidates }
            : { server, op: a.op, tag: tags.pull.trim() },
        );
        return {
          text: a.op === "pull" ? "Image pulled" : "Prune completed",
          errors,
          failed,
        };
      }
      // Each call revalidates current tags, containers and retained releases on the host.
      for (const [index, row] of a.rows.entries()) {
        setProgress(index + 1);
        try {
          await access("images", {
            server,
            op: a.op,
            id: row.id,
            tags: row.tags,
            tag: tags[row.id]?.trim(),
          });
        } catch (error) {
          failed[row.id] = true;
          errors.push(
            name(row) +
              " — " +
              clean(error instanceof Error ? error.message : "Request failed"),
          );
        }
      }
      return {
        text:
          titles[a.op] +
          " · " +
          (a.rows.length - errors.length) +
          " / " +
          a.rows.length +
          " succeeded",
        errors,
        failed,
      };
    },
    onSuccess: (result) => {
      setAction(undefined);
      setNotice(result);
      setChecked(result.failed);
    },
    onSettled: () => query.refetch(),
  });
  const busy = mutation.isPending;
  function open(op: Operation, items: Row[] = []) {
    setTags(
      Object.fromEntries(
        items.map((r) => [r.id, op === "delete" ? (r.tags[0] ?? "") : ""]),
      ),
    );
    setProgress(0);
    mutation.reset();
    setNotice(undefined);
    setAction({ op, rows: items, candidates: data?.candidates ?? [] });
  }
  function operations(items: Row[], batch = false) {
    const item = (
      op: Operation,
      Icon: typeof Tag,
      label: string,
      disabled = false,
    ) => (
      <Menu.Item
        color={op === "delete" ? "red" : undefined}
        leftSection={<Icon size={16} />}
        disabled={disabled}
        onClick={() => !disabled && open(op, items)}
        renderRoot={
          batch
            ? (props) => (
                <Button
                  fullWidth
                  color={op === "delete" ? "red" : undefined}
                  {...props}
                  disabled={disabled}
                />
              )
            : undefined
        }
      >
        {label}
      </Menu.Item>
    );
    return (
      <>
        {item(
          "inspect",
          ScanSearch,
          items.length > 1 ? "Compare images" : "Inspect",
        )}
        {item("layers", Layers, "Layer history")}
        {host.tag && item("tag", Tag, "Re-tag")}
        {host.delete && (
          <>
            <Divider />
            {item(
              "delete",
              Trash2,
              items.length === 1 && items[0].tags.length > 1
                ? "Remove tag"
                : "Delete",
              items.some((r) => !canDelete(r)),
            )}
          </>
        )}
      </>
    );
  }
  const details = action?.op === "inspect" || action?.op === "layers";
  const title =
    action?.op === "inspect" && action.rows.length > 1
      ? "Compare images"
      : action?.op === "delete" &&
          action.rows.length === 1 &&
          action.rows[0].tags.length > 1
        ? "Remove tag"
        : action
          ? titles[action.op]
          : "";
  function input(key: string, label: string) {
    return (
      <TextInput
        label={label}
        placeholder="team/app:v2"
        value={tags[key] ?? ""}
        disabled={busy}
        onChange={(e) => setTags({ ...tags, [key]: e.currentTarget.value })}
      />
    );
  }
  return (
    <Stack>
      <Group justify="space-between">
        <Group gap="xs">
          <ExecuteMenu disabled={!selected.length || !!query.error}>
            {operations(selected, true)}
          </ExecuteMenu>
          {host.pull && (
            <Button
              leftSection={<ArrowDownToLine size={16} />}
              variant="default"
              onClick={() => open("pull")}
            >
              Pull image
            </Button>
          )}
          <Button
            variant="default"
            loading={query.isFetching}
            leftSection={<RefreshCw size={15} />}
            onClick={() => query.refetch()}
          >
            Refresh
          </Button>
          {host.delete && (
            <Button
              variant="light"
              color="red"
              leftSection={<Trash2 size={15} />}
              disabled={!data || !!query.error || !count || data.blocked}
              onClick={() => open("prune")}
            >
              Prune dangling ({count})
            </Button>
          )}
        </Group>
        <Group gap="xs">
          <TextInput
            type="search"
            aria-label="Search images"
            placeholder="Search images…"
            value={search}
            onChange={(e) => {
              setSearch(e.currentTarget.value);
              setChecked({});
            }}
          />
          <Select
            aria-label="Image status"
            placeholder="All statuses"
            clearable
            w={140}
            data={["In Use", "Available", "Dangling", "History"]}
            value={filter}
            onChange={(v) => {
              setFilter(v);
              setChecked({});
            }}
          />
          <Text size="sm">
            {rows.length} / {data?.rows.length ?? 0} images
          </Text>
        </Group>
      </Group>
      {selected.length > 0 && (
        <Group gap="xs">
          <Text size="sm">{selected.length} selected</Text>
          <Button
            variant="subtle"
            size="compact-sm"
            onClick={() => setChecked({})}
          >
            Clear selection
          </Button>
          {host.delete && selected.some((r) => !canDelete(r)) && (
            <Text size="sm">
              Deselect in-use and History images to enable Delete.
            </Text>
          )}
        </Group>
      )}
      {data?.blocked && (
        <Alert color="orange">
          An untagged image belongs to History. Restore its tag before pruning.
        </Alert>
      )}
      {notice && (
        <Alert
          color={notice.errors.length ? "orange" : "green"}
          withCloseButton
          onClose={() => setNotice(undefined)}
          style={wrap}
        >
          {notice.text}
          {notice.errors.map((error, i) => (
            <Text key={i} size="sm">
              {error}
            </Text>
          ))}
        </Alert>
      )}
      {query.error ? (
        <Alert color="red">{clean(query.error.message)}</Alert>
      ) : query.isPending ? (
        <Text>Loading images…</Text>
      ) : (
        <DataTable
          tableKey="managed-images"
          data={rows}
          selectOptions={{ selectKey: (r) => r.id, state: selection }}
          columns={[
            {
              id: "Image",
              accessorFn: name,
              header: ({ column }) => (
                <SortableHeader column={column} title="Image / Tags" />
              ),
              cell: ({ row: { original: r } }) => (
                <Stack gap={2} miw={165} maw={350}>
                  {(r.tags.length ? r.tags : ["Untagged"]).map((tag) => (
                    <Text key={tag} size="sm" fw={500} style={wrap}>
                      {displayTag(tag)}
                    </Text>
                  ))}
                </Stack>
              ),
            },
            {
              id: "Deployments",
              header: "Deployments",
              cell: ({ row: { original: r } }) =>
                r.projects.length ? (
                  <Stack gap={4}>
                    {r.projects.map((p) => (
                      <ResourceLink type="Stack" id={p.id} key={p.id} />
                    ))}
                  </Stack>
                ) : (
                  "—"
                ),
            },
            {
              id: "Status",
              accessorFn: imageStatus,
              header: ({ column }) => (
                <SortableHeader column={column} title="Status" />
              ),
              cell: ({ row: { original: r } }) => (
                <Stack gap={4} align="flex-start">
                  <ResourceStatus status={imageStatus(r)} />
                  {r.retained && <ResourceStatus status="History" />}
                  {r.dangling && <ResourceStatus status="Dangling" />}
                </Stack>
              ),
            },
            {
              accessorKey: "size",
              header: ({ column }) => (
                <SortableHeader column={column} title="Size" />
              ),
              cell: ({ row }) => fmtSizeBytes(row.original.size),
            },
            {
              accessorKey: "created",
              header: ({ column }) => (
                <SortableHeader column={column} title="Created" />
              ),
              cell: ({ row }) => created(row.original),
            },
            {
              id: "Actions",
              header: "",
              cell: ({ row: { original: r } }) => (
                <Menu position="bottom-end">
                  <Menu.Target>
                    <ActionIcon
                      variant="subtle"
                      aria-label={"Actions for " + name(r)}
                    >
                      <Ellipsis size={17} />
                    </ActionIcon>
                  </Menu.Target>
                  <Menu.Dropdown>{operations([r])}</Menu.Dropdown>
                </Menu>
              ),
            },
          ]}
        />
      )}
      <Modal
        opened={!!action}
        title={title}
        size={details && action && action.rows.length > 1 ? "xl" : "lg"}
        onClose={() => !busy && setAction(undefined)}
        withCloseButton={!busy}
      >
        {action && (
          <Stack>
            <Text fw={600}>
              {host.name}
              {action.rows.length > 1 && " · " + action.rows.length + " images"}
            </Text>
            {details ? (
              <SimpleGrid
                cols={{ base: 1, md: action.rows.length > 1 ? 2 : 1 }}
              >
                {action.rows.map((row) => (
                  <Details
                    key={row.id}
                    server={server}
                    row={row}
                    layers={action.op === "layers"}
                  />
                ))}
              </SimpleGrid>
            ) : (
              <>
                {action.op === "prune" && (
                  <Text>
                    Remove {action.candidates.length} unused dangling images
                    across this server. Filters do not apply. Tagged images and
                    volumes are kept.
                  </Text>
                )}
                {action.op === "pull" && (
                  <>
                    <Text>
                      Download a new tag using this server’s registry access.
                      Existing tags cannot be overwritten.
                    </Text>
                    {input("pull", "Repository:tag")}
                  </>
                )}
                {action.op === "tag" && (
                  <Text>
                    Enter a different new repository:tag for each image.
                    Existing tags are kept.
                  </Text>
                )}
                {action.op === "delete" && (
                  <Text>
                    Delete single-tag and untagged images. For images with
                    multiple tags, only the chosen tag is removed.
                  </Text>
                )}
                {action.rows.map((r) => (
                  <Stack gap={4} key={r.id}>
                    <Text fw={500} style={wrap}>
                      {name(r)}
                    </Text>
                    {action.op === "tag"
                      ? input(r.id, "New repository:tag")
                      : r.tags.length > 1 && (
                          <Select
                            disabled={busy}
                            label="Remove only this tag"
                            data={r.tags.map((value) => ({
                              value,
                              label: displayTag(value),
                            }))}
                            value={tags[r.id]}
                            allowDeselect={false}
                            onChange={(v) =>
                              setTags({ ...tags, [r.id]: v || "" })
                            }
                          />
                        )}
                  </Stack>
                ))}
                {mutation.error && (
                  <Alert color="red" style={wrap}>
                    {clean(mutation.error.message)}
                  </Alert>
                )}
                <Group justify="flex-end">
                  {busy && action.rows.length > 1 && (
                    <Text>
                      {progress} / {action.rows.length}
                    </Text>
                  )}
                  <Button
                    variant="default"
                    disabled={busy}
                    onClick={() => setAction(undefined)}
                  >
                    Cancel
                  </Button>
                  <Button
                    color={
                      action.op === "delete" || action.op === "prune"
                        ? "red"
                        : undefined
                    }
                    loading={busy}
                    disabled={
                      action.op === "tag"
                        ? !validTargets(
                            action.rows.map((r) => tags[r.id].trim()),
                          )
                        : action.op === "pull" &&
                          !validTargets([tags.pull?.trim() ?? ""])
                    }
                    onClick={() => mutation.mutate(action)}
                  >
                    {title}
                  </Button>
                </Group>
              </>
            )}
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
