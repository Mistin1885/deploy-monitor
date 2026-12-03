import { useQueryClient } from "@tanstack/react-query";
import { useInvalidate, useRead, useWrite } from "@/lib/hooks";
import { levelSortingFn } from "@/lib/utils";
import {
  RESOURCE_TARGETS,
  ResourceComponents,
  UsableResource,
} from "@/resources";
import { DataTable, SortableHeader, filterBySplit } from "mogh_ui";
import { Section, SectionProps } from "mogh_ui";
import { Button, Group, Modal, Stack, Text, TextInput } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { Types } from "komodo_client";
import { useState } from "react";
import PermissionLevelSelector from "./level-selector";
import SpecificPermissionSelector from "./specific-selector";
import { SearchInput } from "mogh_ui";
import { LabelledSwitch } from "mogh_ui";

export interface BasePermissionsSectionProps extends SectionProps {
  userTarget: Types.UserTarget;
}

export default function BasePermissionsSection({
  userTarget,
  ...sectionProps
}: BasePermissionsSectionProps) {
  const [showAll, setShowAll] = useState(false);
  const [search, setSearch] = useState("");

  const { data: user, isPending: userPending } = useRead(
    "FindUser",
    { user: userTarget.id },
    { enabled: userTarget.type === "User" },
  );
  const { data: group, isPending: groupPending } = useRead(
    "GetUserGroup",
    { user_group: userTarget.id },
    { enabled: userTarget.type === "UserGroup" },
  );

  const inv = useInvalidate();
  const qc = useQueryClient();
  const [pending, setPending] = useState<Types.UpdatePermissionOnResourceType | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const { mutate: update, isPending: saving } = useWrite("UpdatePermissionOnResourceType", {
    onSuccess: () => {
      setPending(null);
      setConfirmation("");
      qc.invalidateQueries();
      notifications.show({
        message: "Updated permissions on target.",
        color: "green",
      });
      if (userTarget.type === "User") {
        inv(["FindUser", { user: userTarget.id }]);
      } else if (userTarget.type === "UserGroup") {
        inv(["GetUserGroup", { user_group: userTarget.id }]);
      }
    },
  });

  const requestUpdate = (request: Types.UpdatePermissionOnResourceType) => {
    if (userTarget.type === "UserGroup") {
      setConfirmation("");
      setPending(request);
    } else update(request);
  };

  const all = userTarget.type === "User" ? user?.all : group?.all;
  const permissions = RESOURCE_TARGETS.map((type) => {
    const permission = all?.[type] ?? Types.PermissionLevel.None;
    return {
      type,
      level: typeof permission === "string" ? permission : permission.level,
      specific: typeof permission === "string" ? [] : permission.specific,
    };
  }).filter(
    (item) =>
      showAll ||
      item.level !== Types.PermissionLevel.None ||
      item.specific.length !== 0,
  );

  const pendingPermission = typeof pending?.permission === "string" ? {level:pending.permission,specific:[]} : pending?.permission;

  const filtered = filterBySplit(permissions, search, (p) => p.type);

  return (
    <Section
      isPending={userTarget.type === "User" ? userPending : groupPending}
      error={
        userTarget.type === "User"
          ? !user
            ? "No user matching ID"
            : undefined
          : !group
            ? "No group matching ID"
            : undefined
      }
      title={userTarget.type === "UserGroup" ? "Global access to every resource" : "Base Permissions on Resource Types"}
      titleFz="h3"
      actions={
        <Group>
          <SearchInput value={search} onSearch={setSearch} />
          <LabelledSwitch
            checked={showAll}
            onCheckedChange={setShowAll}
            label="Show All"
          />
        </Group>
      }
      {...sectionProps}
    >
      {userTarget.type === "UserGroup" && <Text mb="md">These grants apply to every existing and future resource of the selected type, including resources owned by other groups. For access to selected resources only, leave this section at No role with no additional permissions and use Shared resource grants below.</Text>}
      <Modal opened={!!pending} onClose={() => !saving && setPending(null)} title="Confirm global access change" centered>
        <Stack>
          <Text>This changes {group?.name}'s access to every {pending?.resource_type === "Stack" ? "Deployment" : pending?.resource_type}, across all owner groups. Individual resource grants do not restrict global access.</Text>
          <Text>New role: {({None:"No role",Read:"Viewer",Execute:"Operator",Write:"Maintainer"} as Record<string,string>)[pendingPermission?.level ?? "None"]} · Additional permissions: {pendingPermission?.specific?.join(", ") || "None"}</Text>
          <TextInput label={`Type ${group?.name ?? ""} to confirm`} value={confirmation} onChange={e => setConfirmation(e.currentTarget.value)} />
          <Group justify="flex-end">
            <Button variant="default" disabled={saving} onClick={() => setPending(null)}>Cancel</Button>
            <Button color="orange" loading={saving} disabled={!pending || !group?.name || confirmation !== group.name} onClick={() => pending && update(pending)}>Confirm global access</Button>
          </Group>
        </Stack>
      </Modal>
      <DataTable
        tableKey="base-permissions-v1"
        data={filtered}
        columns={[
          {
            accessorKey: "type",
            header: ({ column }) => (
              <SortableHeader column={column} title="Resource Type" />
            ),
            cell: ({ row }) => {
              const RC =
                ResourceComponents[row.original.type as UsableResource];
              return (
                <Group gap="sm">
                  <RC.Icon />
                  <Text>{row.original.type === "Stack" ? "Deployment" : row.original.type}</Text>
                </Group>
              );
            },
          },
          {
            accessorKey: "level",
            sortFn: (a, b) =>
              levelSortingFn(a.original.level, b.original.level),
            header: ({ column }) => (
              <SortableHeader column={column} title="Level" />
            ),
            cell: ({ row }) => (
              <PermissionLevelSelector
                level={row.original.level ?? Types.PermissionLevel.None}
                onChange={(level) => {
                  requestUpdate({
                    user_target: userTarget,
                    resource_type: row.original.type,
                    permission: {
                      level,
                      specific: row.original.specific,
                    },
                  });
                }}
              />
            ),
          },
          {
            header: "Specific",
            cell: ({ row }) => {
              return (
                <SpecificPermissionSelector
                  type={row.original.type}
                  specific={row.original.specific}
                  onChange={(specific) => {
                    requestUpdate({
                      user_target: userTarget,
                      resource_type: row.original.type,
                      permission: {
                        level: row.original.level,
                        specific,
                      },
                    });
                  }}
                />
              );
            },
          },
        ]}
      />
    </Section>
  );
}
