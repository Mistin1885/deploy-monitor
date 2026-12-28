import { useState } from "react";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Code,
  CopyButton,
  Group,
  Menu,
  Modal,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
} from "@mantine/core";
import { Check, Copy, Ellipsis, RefreshCw, Tag, Trash2 } from "lucide-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Page, fmtSizeBytes } from "mogh_ui";
import { ICONS } from "@/lib/icons";
import { access } from "@/components/permissions/access-api";
import ResourceLink from "@/resources/link";

type Item = { id: string; name: string };
type Server = Item & { tag: boolean; delete: boolean };
type Row = {
  id: string;
  tags: string[];
  digests: string[];
  created: number;
  size: number;
  projects: Item[];
  in_use: boolean;
  retained: boolean;
  dangling: boolean;
};
type Inventory = { rows: Row[]; candidates: string[]; blocked: boolean };
type Action =
  | { op: "delete" | "tag"; row: Row }
  | { op: "prune"; candidates: string[] };
const status = (r: Row) => (r.in_use ? "In use" : "Unused");
const short = (r: Row) => r.id.replace(/^sha256:/, "").slice(0, 12);

export default function Images() {
  const [choice, choose] = useState("");
  const servers = useQuery({
    queryKey: ["image-servers"],
    queryFn: () => access<Server[]>("images", { op: "servers" }),
    refetchInterval: 15000,
  });
  const selected =
    servers.data?.find((s) => s.id === choice) ?? servers.data?.[0];
  return (
    <Page title="Images" icon={ICONS.Image}>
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

function Manager({ host }: { host: Server }) {
  const server = host.id;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("All");
  const [action, setAction] = useState<Action>();
  const [tag, setTag] = useState("");
  const [message, setMessage] = useState("");
  const query = useQuery({
    queryKey: ["managed-images", server],
    queryFn: () => access<Inventory>("images", { op: "list", server }),
    refetchInterval: action ? false : 30000,
  });
  const data = query.data;
  const rows =
    data?.rows.filter(
      (r) =>
        (filter === "All" ||
          filter === status(r) ||
          (filter === "History" && r.retained) ||
          (filter === "Dangling" && r.dangling)) &&
        [r.id, ...r.tags, ...r.digests, ...r.projects.map((p) => p.name)].some(
          (s) => s.toLowerCase().includes(search.trim().toLowerCase()),
        ),
    ) ?? [];
  const mutation = useMutation({
    mutationFn: (a: Action) =>
      access<string>("images", {
        server,
        op: a.op,
        ...(a.op === "prune"
          ? { candidates: a.candidates }
          : { id: a.row.id, tags: a.row.tags, tag: tag.trim() }),
      }),
    onSuccess: (result) => {
      setAction(undefined);
      setMessage(result);
    },
    onSettled: () => query.refetch(),
  });
  function open(a: Action) {
    mutation.reset();
    setMessage("");
    setTag(a.op === "delete" ? (a.row.tags[0] ?? "") : "");
    setAction(a);
  }
  const multi = action?.op === "delete" && action.row.tags.length > 1;
  const title =
    action?.op === "tag"
      ? "Re-tag"
      : action?.op === "prune"
        ? "Prune dangling images"
        : multi
          ? "Remove tag"
          : "Delete image";
  const busy = mutation.isPending;
  const count = data?.candidates.length ?? 0;
  return (
    <Stack>
      <Group justify="space-between">
        <Group>
          <TextInput
            type="search"
            aria-label="Search images"
            placeholder="Image, ID or deployment"
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
          />
          <Select
            aria-label="Image status"
            w={145}
            data={["All", "In use", "Unused", "Dangling", "History"]}
            value={filter}
            allowDeselect={false}
            onChange={(v) => setFilter(v || "All")}
          />
          <Text size="sm">
            {rows.length} / {data?.rows.length ?? 0} images
          </Text>
        </Group>
        <Group gap="xs">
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
              onClick={() =>
                data && open({ op: "prune", candidates: data.candidates })
              }
            >
              Prune dangling ({count})
            </Button>
          )}
        </Group>
      </Group>
      {data?.blocked && (
        <Alert color="orange">
          An untagged image belongs to History. Restore its tag before pruning.
        </Alert>
      )}
      {message && (
        <Alert
          color="green"
          withCloseButton
          onClose={() => setMessage("")}
          style={{
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            maxHeight: 160,
            overflowY: "auto",
          }}
        >
          {message}
        </Alert>
      )}
      {query.error ? (
        <Alert color="red">{query.error.message}</Alert>
      ) : query.isPending ? (
        <Text>Loading images…</Text>
      ) : !rows.length ? (
        <Text>No matching images.</Text>
      ) : (
        <Table.ScrollContainer minWidth={780}>
          <Table verticalSpacing="sm" withTableBorder>
            <Table.Thead>
              <Table.Tr>
                {[
                  "Image / Tags",
                  "Deployments",
                  "Status",
                  "Size",
                  "Created",
                  "",
                ].map((h) => (
                  <Table.Th key={h}>{h}</Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r) => (
                <Table.Tr key={r.id}>
                  <Table.Td maw={360} style={{ overflowWrap: "anywhere" }}>
                    {r.tags.length ? (
                      r.tags.map((t) => (
                        <Text key={t} size="sm" fw={500}>
                          {t}
                        </Text>
                      ))
                    ) : (
                      <Text size="sm">{r.digests[0] || "Untagged"}</Text>
                    )}
                    <Group gap={4}>
                      <Code title={r.id}>{short(r)}</Code>
                      <CopyButton value={r.id}>
                        {({ copied, copy }) => (
                          <ActionIcon
                            size="sm"
                            variant="subtle"
                            aria-label="Copy image ID"
                            onClick={copy}
                          >
                            {copied ? <Check size={14} /> : <Copy size={14} />}
                          </ActionIcon>
                        )}
                      </CopyButton>
                    </Group>
                  </Table.Td>
                  <Table.Td>
                    {r.projects.length ? (
                      <Stack gap={4}>
                        {r.projects.map((p) => (
                          <ResourceLink type="Stack" id={p.id} key={p.id} />
                        ))}
                      </Stack>
                    ) : (
                      "—"
                    )}
                  </Table.Td>
                  <Table.Td>
                    <Stack gap={4} align="flex-start">
                      <Badge
                        color={r.in_use ? "green" : "gray"}
                        variant="light"
                      >
                        {status(r)}
                      </Badge>
                      {r.retained && <Badge variant="light">History</Badge>}
                      {r.dangling && (
                        <Badge color="orange" variant="light">
                          Dangling
                        </Badge>
                      )}
                    </Stack>
                  </Table.Td>
                  <Table.Td>{fmtSizeBytes(r.size)}</Table.Td>
                  <Table.Td>
                    {new Date(r.created * 1000).toLocaleString()}
                  </Table.Td>
                  <Table.Td>
                    {host.tag && (
                      <Menu position="bottom-end">
                        <Menu.Target>
                          <ActionIcon
                            variant="subtle"
                            aria-label={"Actions for " + short(r)}
                          >
                            <Ellipsis size={17} />
                          </ActionIcon>
                        </Menu.Target>
                        <Menu.Dropdown>
                          <Menu.Item
                            leftSection={<Tag size={15} />}
                            onClick={() => open({ op: "tag", row: r })}
                          >
                            Re-tag
                          </Menu.Item>
                          {host.delete && (
                            <Menu.Item
                              color="red"
                              leftSection={<Trash2 size={15} />}
                              disabled={r.in_use || r.retained}
                              onClick={() => open({ op: "delete", row: r })}
                            >
                              {r.tags.length > 1 ? "Remove tag" : "Delete"}
                            </Menu.Item>
                          )}
                        </Menu.Dropdown>
                      </Menu>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      <Modal
        opened={!!action}
        title={title}
        onClose={() => !busy && setAction(undefined)}
        withCloseButton={!busy}
      >
        {action && (
          <Stack>
            <Text fw={600}>{host.name}</Text>
            {action.op === "prune" ? (
              <>
                <Text>
                  Remove {action.candidates.length} unused dangling images
                  across this server. Search filters do not apply. Tagged images
                  and volumes are kept.
                </Text>
                <Stack gap={4} mah={160} style={{ overflowY: "auto" }}>
                  {action.candidates.map((id) => (
                    <Code key={id}>{id.slice(7, 19)}</Code>
                  ))}
                </Stack>
              </>
            ) : (
              <>
                <Code style={{ overflowWrap: "anywhere" }}>
                  {action.row.id}
                </Code>
                {action.op === "tag" ? (
                  <TextInput
                    label="New repository:tag"
                    description="Existing tags are kept. A tag cannot be overwritten."
                    placeholder="team/app:v2"
                    value={tag}
                    onChange={(e) => setTag(e.currentTarget.value)}
                  />
                ) : multi ? (
                  <Select
                    label="Remove only this tag"
                    data={action.row.tags}
                    value={tag}
                    allowDeselect={false}
                    onChange={(v) => setTag(v || "")}
                  />
                ) : (
                  <Text style={{ overflowWrap: "anywhere" }}>
                    Delete{" "}
                    {action.row.tags[0] ||
                      action.row.digests[0] ||
                      "this untagged image"}{" "}
                    from this server?
                  </Text>
                )}
              </>
            )}
            {mutation.error && (
              <Alert color="red">{mutation.error.message}</Alert>
            )}
            <Group justify="flex-end">
              <Button
                variant="default"
                disabled={busy}
                onClick={() => setAction(undefined)}
              >
                Cancel
              </Button>
              <Button
                color={action.op === "tag" ? undefined : "red"}
                loading={busy}
                disabled={
                  action.op === "tag" &&
                  !/^[^\s@]+:[\w][\w.-]{0,127}$/.test(tag.trim())
                }
                onClick={() => mutation.mutate(action)}
              >
                {title}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
