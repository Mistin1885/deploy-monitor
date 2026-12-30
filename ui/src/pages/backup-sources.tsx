import {
  ActionIcon,
  Badge,
  Button,
  Checkbox,
  CopyButton,
  Group,
  Paper,
  Stack,
  Text,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  FileText,
  Folder,
  HardDrive,
} from "lucide-react";
import { ResourceStatus } from "@/components/resource-status";
import "./backup-sources.css";

export type Source = {
  id: string;
  path: string;
  methods: string[];
  blocked: boolean;
  mounts: {
    service: string;
    kind: string;
    volume: string;
    dest: string;
    rw: boolean;
  }[];
};
export type Project = {
  name: string;
  kind: string;
  sources: string[];
  entries?: Source[];
  blocked: boolean;
};
const names: Record<string, string> = {
  config: "Config",
  mongo: "MongoDB",
  postgres: "PostgreSQL",
  files: "Files",
  subset: "Selected folders",
  review: "Rule required",
};
const safe = (v: string) => v.replace(/[a-f0-9]{64}/gi, "volume");
export const shortName = (s: Source) =>
  safe(
    s.mounts[0]?.volume || s.path.split("/").filter(Boolean).pop() || s.path,
  );
function PathLine({ title, path }: { title: string; path: string }) {
  return (
    <Group gap={6} wrap="nowrap">
      <Text size="xs" fw={600} w={68} style={{ flexShrink: 0 }}>
        {title}
      </Text>
      <Text
        ff="monospace"
        size="xs"
        style={{
          whiteSpace: "normal",
          overflowWrap: "anywhere",
          flex: 1,
          minWidth: 0,
        }}
      >
        {safe(path)}
      </Text>
      <CopyButton value={path}>
        {({ copied, copy }) => (
          <Tooltip label={copied ? "Copied" : "Copy path"}>
            <ActionIcon
              variant="subtle"
              color={copied ? "green" : "gray"}
              size="sm"
              aria-label={"Copy " + title + " path"}
              onClick={copy}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </ActionIcon>
          </Tooltip>
        )}
      </CopyButton>
    </Group>
  );
}
export function SourcePanel({
  project: p,
  open,
  toggle,
  ids,
  change,
}: {
  project: Project;
  open: boolean;
  toggle: () => void;
  ids: string[];
  change: (ids: string[]) => void;
}) {
  const entries = p.entries ?? [];
  const available = entries.filter((s) => !s.blocked);
  const count = ids.length;
  return (
    <>
      <UnstyledButton
        className="backup-project"
        aria-expanded={open}
        onClick={toggle}
      >
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        <Text
          size="sm"
          fw={500}
          style={{ overflowWrap: "anywhere", whiteSpace: "normal" }}
        >
          {p.name}
        </Text>
      </UnstyledButton>
      {open && (
        <Paper className="backup-children" withBorder radius="md">
          <Group justify="space-between" p="sm" gap="xs">
            <Group gap="xs">
              <Text fw={600} size="sm">
                Backup sources
              </Text>
              <Text size="sm">
                {count} of {entries.length} included
              </Text>
            </Group>
            {!!available.length && (
              <Group gap="xs">
                <Button
                  size="compact-xs"
                  variant="default"
                  disabled={count === available.length}
                  onClick={() => change(available.map((s) => s.id))}
                >
                  Include all
                </Button>
                <Button
                  size="compact-xs"
                  variant="default"
                  disabled={!count}
                  onClick={() => change([])}
                >
                  Exclude all
                </Button>
              </Group>
            )}
          </Group>
          {!entries.length && (
            <Text size="sm" px="sm" pb="sm">
              {p.entries
                ? "No persistent sources detected. Check whether the container stores data only in its writable layer."
                : "Update the host agent to manage individual sources."}
            </Text>
          )}
          {entries.map((s) => {
            const included = ids.includes(s.id);
            const Icon = s.methods.includes("config")
              ? FileText
              : s.methods.some((m) => m === "mongo" || m === "postgres")
                ? Database
                : s.mounts[0]?.kind === "volume"
                  ? HardDrive
                  : Folder;
            return (
              <div className="backup-source" key={s.id}>
                <Group gap="xs" wrap="nowrap" align="start">
                  <Checkbox
                    aria-label={"Include " + shortName(s)}
                    checked={included}
                    disabled={s.blocked}
                    onChange={() =>
                      change(
                        included
                          ? ids.filter((i) => i !== s.id)
                          : [...ids, s.id],
                      )
                    }
                  />
                  <Stack gap={4} style={{ minWidth: 0 }}>
                    <Group gap={6} wrap="nowrap">
                      <Icon size={16} style={{ flexShrink: 0 }} />
                      <Text
                        fw={600}
                        size="sm"
                        style={{ overflowWrap: "anywhere" }}
                      >
                        {shortName(s)}
                      </Text>
                    </Group>
                    <Group gap={4}>
                      {s.methods.map((m) => (
                        <Badge size="sm" variant="light" key={m}>
                          {names[m] ?? m}
                        </Badge>
                      ))}
                      {s.mounts.length > 1 && (
                        <Badge size="sm" color="grape" variant="light">
                          Shared
                        </Badge>
                      )}
                    </Group>
                    {s.blocked && (
                      <Text size="xs">Requires a host backup rule.</Text>
                    )}
                  </Stack>
                </Group>
                <Stack gap={4} className="backup-paths">
                  <PathLine title="Host" path={s.path} />
                  {s.mounts.map((m) => (
                    <Group key={m.service + m.dest} gap={6} wrap="nowrap">
                      <Text
                        size="xs"
                        fw={600}
                        w={68}
                        style={{ flexShrink: 0, overflowWrap: "anywhere" }}
                      >
                        {m.service}
                      </Text>
                      <Text
                        size="xs"
                        ff="monospace"
                        style={{ overflowWrap: "anywhere", minWidth: 0 }}
                      >
                        {safe(m.dest)}
                      </Text>
                      <Tooltip label={m.rw ? "Read / write" : "Read only"}>
                        <Badge
                          size="sm"
                          color={m.rw ? "teal" : "blue"}
                          variant="light"
                          style={{ flexShrink: 0 }}
                        >
                          {m.rw ? "RW" : "RO"}
                        </Badge>
                      </Tooltip>
                    </Group>
                  ))}
                </Stack>
                <div className="backup-state">
                  <ResourceStatus
                    status={
                      s.blocked
                        ? "NO RESOURCE"
                        : included
                          ? "Included"
                          : "Excluded"
                    }
                  />
                </div>
              </div>
            );
          })}
        </Paper>
      )}
    </>
  );
}
