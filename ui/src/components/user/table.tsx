import { useAccess } from "@/components/permissions/access-api";
import { useRead, useUser } from "@/lib/hooks";
import { ICONS } from "@/lib/icons";
import { ConfirmButton } from "mogh_ui";
import { ConfirmModal } from "mogh_ui";
import { DataTable, DataTableFeatures } from "mogh_ui";
import { StatusBadge } from "mogh_ui";
import { Badge, BoxProps } from "@mantine/core";
import { ColumnDef } from "@tanstack/react-table";
import { Types } from "komodo_client";
import { useNavigate } from "react-router-dom";

export interface UserTableProps extends BoxProps {
  users: Types.User[];
  onUserRemove?: (user_id: string) => void;
  userRemoveDisabled?: (user_id: string) => boolean;
  onUserDelete?: (user_id: string) => Promise<unknown>;
  userDeleteDisabled?: (user_id: string) => boolean;
  noBorder?: boolean;
}

export default function UserTable({
  users,
  onUserRemove,
  userRemoveDisabled,
  onUserDelete,
  userDeleteDisabled,
  noBorder,
  ...boxProps
}: UserTableProps) {
  const user = useUser().data;
  const groupAccess = useAccess().data?.active;
  const groups = useRead("ListUserGroups", {}).data ?? [];
  const nav = useNavigate();
  const columns: ColumnDef<
    DataTableFeatures,
    Types.User,
    "User" | "Admin" | "Super Admin"
  >[] = [
    { header: "Username", accessorKey: "username" },
    {
      header: "Type",
      accessorKey: "config.type",
      cell: ({ row }) => <Badge>{row.original.config.type}</Badge>,
    },
    {
      header: groupAccess ? "Platform access" : "Level",
      accessorFn: (user) =>
        user.admin ? (groupAccess ? "Admin" : user.super_admin ? "Super Admin" : "Admin") : "User",
    },
    {
      header: "Enabled",
      cell: ({ row }) => {
        return (
          <StatusBadge
            text={row.original.enabled ? "Enabled" : "Disabled"}
            intent={row.original.enabled ? "Good" : "Critical"}
          />
        );
      },
    },
  ];

  if (groupAccess) columns.splice(2,0,{header:"Groups",cell:({row})=>groups.filter(g=>g.everyone||g.users?.includes(row.original._id?.$oid??"")||(g.system==="unassigned-v1"&&!groups.some(other=>other.users?.includes(row.original._id?.$oid??"")))).map(g=>g.name).join(", ")||"No groups"});

  if (onUserRemove) {
    columns.push({
      header: "Remove",
      cell: ({ row }) => (
        <ConfirmButton
          disabled={userRemoveDisabled?.(row.original._id?.$oid ?? "") ?? false}
          variant="filled"
          color="red"
          icon={<ICONS.Remove size="1rem" />}
          onClick={(e) => {
            e.stopPropagation();
            onUserRemove(row.original._id?.$oid!);
          }}
        >
          Remove
        </ConfirmButton>
      ),
    });
  }

  if (onUserDelete) {
    columns.push({
      header: "Delete",
      cell: ({ row }) => (
        <ConfirmModal
          icon={<ICONS.Delete size="1rem" />}
          confirmText={row.original.username}
          onConfirm={() => onUserDelete(row.original._id?.$oid!)}
          disabled={
            row.original._id?.$oid
              ? (userDeleteDisabled?.(row.original._id.$oid) ?? true)
              : true
          }
          confirmProps={{ variant: "filled", color: "red" }}
        >
          Delete
        </ConfirmModal>
      ),
    });
  }

  return (
    <DataTable
      noBorder={noBorder}
      tableKey="user-table"
      data={users}
      columns={columns}
      onRowClick={(row) =>
        row._id?.$oid === user?._id?.$oid
          ? nav("/profile")
          : nav(`/users/${row._id!.$oid}`)
      }
      {...boxProps}
    />
  );
}
