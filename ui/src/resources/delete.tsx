import {useStorageCheck} from "./stack/volume-check";
import {Text} from "@mantine/core";
function RetainedVolumes({id}:{id:string}) {
  const {check}=useStorageCheck(id);
  const names=check.data?.retained;
  return <Text size="sm" mt="xs">Registered volumes and their data will be retained{names?.length?" • "+names.join(", "):"."}</Text>;
}
import { useAccess } from "@/components/permissions/access-api";
import { Types } from "komodo_client";
import { useNavigate } from "react-router-dom";
import { UsableResource } from ".";
import { usePermissions, useRead, useWrite } from "@/lib/hooks";
import { usableResourcePath } from "@/lib/utils";
import { ConfirmModal } from "mogh_ui";
import { ICONS } from "@/lib/icons";

export default function DeleteResource({
  type,
  id,
}: {
  type: UsableResource;
  id: string;
}) {
  const nav = useNavigate();
  const key = type === "ResourceSync" ? "sync" : type.toLowerCase();
  const groupAccess = useAccess().data?.active;
  const { canWrite, specific } = usePermissions({ type, id });
  const resource = useRead(`Get${type}`, {
    [key]: id,
  } as any).data;
  const { mutateAsync, isPending } = useWrite(`Delete${type}`, {
    onSuccess: () => nav(`/${usableResourcePath(type)}`),
  });

  if (!resource || !canWrite || (groupAccess && !specific.includes(Types.SpecificPermission.Delete))) return null;

  return (
    <ConfirmModal
      title={
        <>
          Confirm <b>Delete</b>
          {type==="Stack" && <RetainedVolumes id={id} />}
        </>
      }
      confirmButtonContent="Delete"
      icon={<ICONS.Delete size="1rem" />}
      targetNoIcon
      targetProps={{ w: "fit", px: "xs" }}
      confirmText={resource.name}
      onConfirm={() => mutateAsync({ id })}
      loading={isPending}
      confirmProps={{ variant: "filled", color: "red" }}
    >
      <ICONS.Delete size="1.3rem" />
    </ConfirmModal>
  );
}
