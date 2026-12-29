import { access, useAccess } from "@/components/permissions/access-api";
import { useSetTitle, useUser } from "@/lib/hooks";
import {
  Button,
  Group,
  Modal,
  PasswordInput,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ICONS } from "@/lib/icons";
import GitTokenHelp from "./token-help";

import {
  gitOptions,
  type ScopedAccount,
} from "@/components/config/git-accounts";

export default function GroupProviders() {
  useSetTitle("Providers");
  const user = useUser().data;
  const status = useAccess().data;
  const groups = (status?.groups ?? [])
    .filter((g) => status?.git_setup_groups?.includes(g._id!.$oid))
    .map((g) => ({ value: g._id!.$oid, label: g.name }));
  const client = useQueryClient();
  const accounts = useQuery({
    queryKey: ["group-git-accounts", user?._id?.$oid],
    queryFn: () => access<ScopedAccount[]>("git-accounts"),
    refetchInterval: 15000,
  });
  const [opened, setOpened] = useState(false);
  const [group, setGroup] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function close() {
    setOpened(false);
    setToken("");
    setLabel("");
    setGroup(null);
    setError("");
  }
  async function create() {
    setBusy(true);
    setError("");
    try {
      const account = await access<{ username: string }>("git-accounts", {
        group_id: group,
        label: label.trim(),
        token: token.trim(),
      });
      close();
      void client.invalidateQueries({ queryKey: ["group-git-accounts"] });
      void client.invalidateQueries({ queryKey: ["access-status"] });
      notifications.show({
        message: "Added Git account " + account.username,
        color: "green",
      });
    } catch {
      setError(
        "Could not add account. Check the label, fine-grained token and group membership.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Stack>
      <Group justify="space-between">
        <Text fw={600}>Git Accounts</Text>
        {!!groups.length && (
          <Button
            leftSection={<ICONS.Create size="1rem" />}
            onClick={() => {
              setGroup(groups.length === 1 ? groups[0].value : null);
              setOpened(true);
            }}
          >
            New Account
          </Button>
        )}
      </Group>
      <Text size="sm">
        Select an account in New Deployment to read a private GitHub repository.
        Administrators manage account changes and removal.
      </Text>
      {!groups.length && (
        <Text size="sm">
          Ask an administrator to assign an account or add you to a deployment
          group.
        </Text>
      )}
      {accounts.isPending ? (
        <Text>Loading accounts…</Text>
      ) : accounts.isError ? (
        <Text c="red">Could not load accounts.</Text>
      ) : !accounts.data.length ? (
        <Text>No accounts assigned.</Text>
      ) : (
        gitOptions(accounts.data, "github.com").map((option) => (
          <Text key={option.value} style={{ overflowWrap: "anywhere" }}>
            {option.label}
          </Text>
        ))
      )}
      <Modal
        opened={opened}
        onClose={() => {
          if (!busy) close();
        }}
        title="Create Git Account"
        size="lg"
      >
        <Stack>
          <Select
            label="Group"
            data={groups}
            value={group}
            onChange={setGroup}
            allowDeselect={false}
          />
          <TextInput
            label="Account label"
            description="Letters, numbers and hyphens. A unique suffix is added automatically."
            maxLength={39}
            value={label}
            onChange={(e) => setLabel(e.currentTarget.value)}
          />
          <Text size="sm">
            All members of this group can read repositories covered by this
            token. Platform administrators can view the token. On GitHub, select
            only the required repository and grant Contents read-only access.
          </Text>
          <Group gap="xs">
            <Text size="sm" fw={500}>
              GitHub fine-grained token
            </Text>
            <GitTokenHelp />
          </Group>
          <PasswordInput
            aria-label="GitHub fine-grained token"
            autoComplete="new-password"
            value={token}
            onChange={(e) => setToken(e.currentTarget.value)}
            error={error}
          />
          <Button
            loading={busy}
            disabled={
              !groups.some((g) => g.value === group) ||
              !/^[a-zA-Z0-9-]{1,39}$/.test(label.trim()) ||
              !token.trim().startsWith("github_pat_")
            }
            onClick={create}
          >
            Add read-only account
          </Button>
        </Stack>
      </Modal>
    </Stack>
  );
}
